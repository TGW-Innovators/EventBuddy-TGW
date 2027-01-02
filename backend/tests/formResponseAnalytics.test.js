process.env.NODE_ENV = "test";
process.env.JWT_SECRET ||= "synthetic-form-analytics-test-secret";

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const Form = require("../models/Form");
const FormResponse = require("../models/FormResponse");
const User = require("../models/User");
const { errorHandler } = require("../utils/errorHandler");
const { summarizeFormResponses } = require("../utils/formResponseAnalytics");
const formsRouter = require("../routes/forms");

const fields = [
  { label: "Name", type: "text" },
  { label: "Contact", type: "email" },
  { label: "Notes", type: "textarea" },
  { label: "Size", type: "dropdown", options: ["S", "M", "L"] },
  { label: "Experience", type: "radio", options: ["New", "Returning"] },
  { label: "Interests", type: "checkbox", options: ["Art", "Tech", "__proto__"] },
];
const response = (answers, form = "form-1") => ({ _id: "private-id", form, submittedAt: "2026-01-01", answers });
const seed = () => [
  response({ Name: "Private Person", Contact: "private@example.invalid", Notes: "private free text", Size: "S", Experience: "New", Interests: ["Art", "Tech", "Art"] }),
  response({ Name: " ", Contact: "", Notes: "Another private value", Size: "M", Experience: "Returning", Interests: ["Tech", "__proto__", "removed selection"] }),
  response({ Size: "removed size", Experience: { secret: "private object" }, Interests: ["removed selection"], OldLabel: "removed field" }),
  response({ Name: 42, Notes: null, Size: "", Interests: [] }),
  response({ Name: "Other form private data", Size: "L" }, "form-2"),
];

const byLabel = (result, label) => result.fields.find((field) => field.label === label);

function query(value) {
  return {
    populate() { return this; }, select() { return this; },
    then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
  };
}

describe("GET /api/forms/:formId/analytics", () => {
  let server, base, form, responses, scans, closes, projection, cursorOptions, reads, changed, cursorError;
  const originals = { user: User.findById, form: Form.findById, find: FormResponse.find };
  before(async () => {
    User.findById = (id) => query({ _id: id, role: id === "admin" ? "admin" : id === "participant" ? "participant" : "organizer", isVerified: id !== "unverified" });
    Form.findById = (id) => {
      reads += 1;
      const value = form && id === form._id ? { ...form, __v: changed && reads > 1 ? form.__v + 1 : form.__v } : null;
      return query(value);
    };
    FormResponse.find = (filter) => ({
      select(spec) { projection = spec; return this; },
      lean() { return this; },
      cursor(options) {
        cursorOptions = options;
        scans += 1;
        return {
          async *[Symbol.asyncIterator]() {
            for (const row of responses.filter((item) => item.form === filter.form)) {
              if (cursorError) throw new Error("test cursor failure");
              yield row;
            }
          },
          async close() { closes += 1; },
        };
      },
    });
    const app = express();
    app.use(express.json());
    app.use("/api/forms", formsRouter);
    app.use(errorHandler);
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${server.address().port}/api/forms`;
  });
  beforeEach(() => {
    form = { _id: "form-1", __v: 2, event: { organizer: "owner" }, fields, isPublished: true, archivedAt: null };
    responses = seed();
    scans = closes = reads = 0;
    projection = cursorOptions = null;
    changed = cursorError = false;
  });
  after(async () => {
    User.findById = originals.user;
    Form.findById = originals.form;
    FormResponse.find = originals.find;
    await new Promise((resolve) => server.close(resolve));
  });
  const get = (id = "owner", formId = "form-1") => fetch(`${base}/${formId}/analytics`, {
    headers: id ? { Authorization: `Bearer ${jwt.sign({ id }, process.env.JWT_SECRET)}` } : {},
  });

  test("summarizes each supported field, deduplicates checkbox selections and excludes respondent data", async () => {
    const res = await get();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.totalResponses, 4);
    assert.equal(data.fields.length, 6);
    assert.deepEqual(byLabel(data, "Name"), { label: "Name", type: "text", answeredCount: 1, unansweredCount: 2, unmappedCount: 1 });
    assert.deepEqual(byLabel(data, "Contact"), { label: "Contact", type: "email", answeredCount: 1, unansweredCount: 3, unmappedCount: 0 });
    assert.deepEqual(byLabel(data, "Notes"), { label: "Notes", type: "textarea", answeredCount: 2, unansweredCount: 2, unmappedCount: 0 });
    assert.deepEqual(byLabel(data, "Size"), { label: "Size", type: "dropdown", answeredCount: 2, unansweredCount: 1, unmappedCount: 1, options: [{ option: "S", count: 1 }, { option: "M", count: 1 }, { option: "L", count: 0 }] });
    assert.deepEqual(byLabel(data, "Experience"), { label: "Experience", type: "radio", answeredCount: 2, unansweredCount: 1, unmappedCount: 1, options: [{ option: "New", count: 1 }, { option: "Returning", count: 1 }] });
    assert.deepEqual(byLabel(data, "Interests"), { label: "Interests", type: "checkbox", answeredCount: 2, unansweredCount: 1, unmappedCount: 1, options: [{ option: "Art", count: 1 }, { option: "Tech", count: 2 }, { option: "__proto__", count: 1 }] });
    assert.ok(data.fields.every((field) => field.answeredCount + field.unansweredCount + field.unmappedCount === 4));
    for (const secret of ["Private Person", "private@example.invalid", "private free text", "Another private value", "private-id", "submittedAt", "removed selection", "removed size", "removed field", "Other form private data"]) {
      assert.equal(JSON.stringify(data).includes(secret), false, secret);
    }
    assert.deepEqual(projection, { answers: 1, _id: 0 });
    assert.ok(cursorOptions.batchSize > 0 && cursorOptions.batchSize <= 250);
    assert.equal(scans, 1);
    assert.equal(closes, 1);
  });

  test("empty form and edited questions before submissions preserve zero-count options", async () => {
    responses = [];
    form.fields = [{ label: "New choice", type: "radio", options: ["A", "B"] }, { label: "New email", type: "email" }];
    form.__v += 1;
    const res = await get();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.totalResponses, 0);
    assert.deepEqual(data.fields.map((field) => field.label), ["New choice", "New email"]);
    assert.deepEqual(data.fields[0].options, [{ option: "A", count: 0 }, { option: "B", count: 0 }]);
    assert.ok(data.fields.every((field) => field.answeredCount === 0 && field.unansweredCount === 0 && field.unmappedCount === 0));
  });

  test("metadata edit, closed and archived forms retain aggregates; deleted forms and events return 404", async () => {
    form.title = "Renamed form";
    form.__v += 1;
    const edited = await (await get()).json();
    form.isPublished = false;
    assert.deepEqual(await (await get()).json(), edited);
    form.archivedAt = new Date();
    assert.deepEqual(await (await get()).json(), edited);
    assert.deepEqual(await (await get("admin")).json(), edited);
    form.event = null;
    assert.equal((await get("admin")).status, 404);
    form = null;
    assert.equal((await get()).status, 404);
  });

  test("owner/admin only; unauthenticated, participant, other organizer, and unverified users never query responses", async () => {
    for (const [id, status] of [[null, 401], ["participant", 403], ["other", 403], ["unverified", 403]]) {
      assert.equal((await get(id)).status, status);
    }
    assert.equal(scans, 0);
    assert.equal((await get("admin")).status, 200);
    assert.equal(scans, 1);
  });

  test("rejects a definition change during scan and closes cursor on success or failure", async () => {
    changed = true;
    assert.equal((await get()).status, 409);
    assert.equal(closes, 1);
    changed = false;
    cursorError = true;
    assert.equal((await get()).status, 500);
    assert.equal(closes, 2);
  });
});

test("aggregate counts cannot read inherited answer fields or emit unconfigured values", async () => {
  const inherited = Object.create({ Name: "inherited private answer", Size: "S" });
  inherited.Interests = ["Art", "Art", "unknown"];
  const data = await summarizeFormResponses(fields, [response(inherited), response(null)]);
  assert.equal(data.totalResponses, 2);
  assert.equal(byLabel(data, "Name").unansweredCount, 2);
  assert.equal(byLabel(data, "Size").options[0].count, 0);
  assert.equal(byLabel(data, "Interests").options[0].count, 1);
  const malformed = await summarizeFormResponses([{ label: "0", type: "text" }], [response("not a map"), response(["not a map"])]);
  assert.equal(malformed.fields[0].answeredCount, 0);

});
