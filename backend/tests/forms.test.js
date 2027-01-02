process.env.NODE_ENV = "test";

const { test, describe, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const Event = require("../models/Event");
const emailService = require("../utils/emailService");
const openRouterClient = require("../utils/openRouterClient");
const formsRouter = require("../routes/forms");

const User = require("../models/User");
const Form = require("../models/Form");
const FormResponse = require("../models/FormResponse");
const { errorHandler } = require("../utils/errorHandler");

function makeQuery(result) {
  const query = {
    select: () => query,
    populate: () => query,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    catch: (reject) => Promise.resolve(result).catch(reject),
  };
  return query;
}

describe("Form response pagination and CSV streaming", () => {
  let server;
  let baseUrl;
  let mockResponses = [];
  let cursorCalls = 0;
  let awaitedQueryCalls = 0;
  let lastCursorOptions = null;
  let lastSort = null;
  let lastSkip = null;
  let lastLimit = null;

  const mockUsers = {
    "u-owner": {
      _id: "u-owner",
      role: "organizer",
      email: "owner@forms.test",
      isVerified: true,
    },
    "u-other": {
      _id: "u-other",
      role: "organizer",
      email: "other@forms.test",
      isVerified: true,
    },
    "u-admin": {
      _id: "u-admin",
      role: "admin",
      email: "admin@forms.test",
      isVerified: true,
    },
  };

  const mockForm = {
    _id: "form-1",
    __v: 3,
    title: "Response export test",
    event: { _id: "event-1", organizer: "u-owner" },
    fields: [
      { label: "Email" },
      { label: "Notes" },
      { label: "Choices" },
    ],
  };

  const originals = {
    userFindById: User.findById,
    formFindById: Form.findById,
    responseFind: FormResponse.find,
    responseCountDocuments: FormResponse.countDocuments,
  };

  const signToken = (id) =>
    jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: "1h" });

  const makeResponse = (id, submittedAt, answers = {}) => ({
    _id: id,
    form: "form-1",
    submittedAt: new Date(submittedAt),
    answers,
  });

  const sortRows = (rows, sort) => {
    const entries = Object.entries(sort || {});
    return rows.sort((left, right) => {
      for (const [field, direction] of entries) {
        const a = left[field] instanceof Date
          ? left[field].getTime()
          : String(left[field] ?? "");
        const b = right[field] instanceof Date
          ? right[field].getTime()
          : String(right[field] ?? "");
        if (a < b) return -1 * direction;
        if (a > b) return 1 * direction;
      }
      return 0;
    });
  };

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars";

    User.findById = (id) => makeQuery(mockUsers[id?.toString()] || null);
    Form.findById = (id) => makeQuery(id?.toString() === "form-1" ? mockForm : null);

    FormResponse.countDocuments = async (filter) =>
      mockResponses.filter((response) => response.form === filter.form.toString()).length;

    FormResponse.find = (filter) => {
      let rows = mockResponses.filter(
        (response) => response.form === filter.form.toString()
      );
      const query = {
        sort: (spec) => {
          lastSort = spec;
          rows = sortRows([...rows], spec);
          return query;
        },
        skip: (amount) => {
          lastSkip = amount;
          rows = rows.slice(amount);
          return query;
        },
        limit: (amount) => {
          lastLimit = amount;
          rows = rows.slice(0, amount);
          return query;
        },
        lean: () => query,
        then: (resolve, reject) => {
          awaitedQueryCalls += 1;
          return Promise.resolve(rows).then(resolve, reject);
        },
        cursor: (options) => {
          cursorCalls += 1;
          lastCursorOptions = options;
          const cursorRows = [...rows];
          let index = 0;
          return {
            async next() {
              return cursorRows[index++] || null;
            },
            async close() {},
            async *[Symbol.asyncIterator]() {
              while (index < cursorRows.length) {
                yield cursorRows[index++];
              }
            },
          };
        },
      };
      return query;
    };

    const app = express();
    app.use(express.json());
    app.use("/api/forms", require("../routes/forms"));
    app.use(errorHandler);

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    User.findById = originals.userFindById;
    Form.findById = originals.formFindById;
    FormResponse.find = originals.responseFind;
    FormResponse.countDocuments = originals.responseCountDocuments;
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  const getHeaders = (userId) => ({
    Authorization: `Bearer ${signToken(userId)}`,
  });

  const seedOrderedResponses = () => {
    mockResponses = [
      makeResponse("r1", "2026-01-01T10:00:00.000Z"),
      makeResponse("r2", "2026-01-03T10:00:00.000Z"),
      makeResponse("r3", "2026-01-03T10:00:00.000Z"),
      makeResponse("r4", "2026-01-02T10:00:00.000Z"),
      makeResponse("r5", "2026-01-01T10:00:00.000Z"),
    ];
    lastSort = null;
    lastSkip = null;
    lastLimit = null;
  };

  const change = (method, body, user = "u-owner") => fetch(`${baseUrl}/api/forms/form-1`, {
    method,
    headers: { ...getHeaders(user), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  test("only the owning organizer or an admin can edit or archive", async () => {
    for (const method of ["PATCH", "DELETE"]) {
      assert.equal((await change(method, {}, "u-other")).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/forms/form-1`, { method })).status, 401);
    }
  });

  test("rejects invalid definitions and injected state before writing", async () => {
    const field = { type: "text", label: "Name" };
    for (const patch of [
      { version: { $ne: 3 }, title: "Changed" },
      { title: " " }, { isPublished: "false" }, { event: "different" }, { archivedAt: null },
      { fields: [] }, { fields: [field, { ...field, label: " Name " }] },
      { fields: [{ label: "constructor", type: "text" }] },
      { fields: [{ label: "Pick", type: "radio", options: [] }] },
      { fields: [{ label: "Pick", type: "unsupported" }] },
    ]) {
      assert.equal((await change("PATCH", patch)).status, 400);
    }
  });

  test("rejects duplicate or blank labels when creating a form", async (t) => {
    t.mock.method(Event, "findById", () => makeQuery({ _id: "event-1", organizer: "u-owner" }));
    const create = t.mock.method(Form, "create", async (payload) => payload);
    const base = { title: "Registration", isPublished: true };
    const field = (label) => ({ label, type: "text" });
    for (const fields of [
      [field("New Field"), field("New Field")],
      [field(" Name "), field("Name")],
      [field(""), field("Email")],
      [field("   ")],
      [field("constructor")],
    ]) {
      const response = await fetch(`${baseUrl}/api/forms/event/event-1`, {
        method: "POST",
        headers: { ...getHeaders("u-owner"), "Content-Type": "application/json" },
        body: JSON.stringify({ ...base, fields }),
      });
      assert.equal(response.status, 400, JSON.stringify(fields));
    }
    assert.equal(create.mock.callCount(), 0);

    const response = await fetch(`${baseUrl}/api/forms/event/event-1`, {
      method: "POST",
      headers: { ...getHeaders("u-owner"), "Content-Type": "application/json" },
      body: JSON.stringify({ ...base, fields: [field(" Name "), field("Email")] }),
    });
    assert.equal(response.status, 201);
    assert.deepEqual((await response.json()).form.fields.map(({ label }) => label), ["Name", "Email"]);
    assert.equal(create.mock.callCount(), 1);
  });

  test("rejects publication of legacy forms containing duplicate labels", async (t) => {
    t.mock.method(Form, "findById", () => makeQuery({
      ...mockForm,
      isPublished: false,
      fields: [{ label: "New Field", type: "text" }, { label: "New Field", type: "text" }],
    }));
    const update = t.mock.method(Form, "findOneAndUpdate", async () => ({ isPublished: true }));
    const response = await change("PATCH", { isPublished: true, version: 3 });
    assert.equal(response.status, 400);
    assert.equal(update.mock.callCount(), 0);
  });

  test("allows publication changes but preserves fields with prior responses", async (t) => {
    const fields = [{ type: "text", label: "Question" }];
    t.mock.method(FormResponse, "exists", async () => ({ _id: "saved" }));
    const update = t.mock.method(Form, "findOneAndUpdate", async (_, changes) => changes.$set);
    assert.equal((await change("PATCH", { fields })).status, 409);
    assert.equal(update.mock.callCount(), 0);
    const res = await change("PATCH", { title: " Corrected ", isPublished: false }, "u-admin");
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).form, { title: "Corrected", isPublished: false });
  });

  test("field updates check version and first-submission lock atomically", async (t) => {
    t.mock.method(FormResponse, "exists", async () => null);
    t.mock.method(Form, "findOneAndUpdate", async (filter, changes) => {
      assert.deepEqual(filter.fieldsLocked, { $ne: true });
      assert.equal(filter.archivedAt, null);
      return filter.__v === 3 ? changes.$set : null;
    });
    const fields = [{ type: "email", label: " Contact " }];
    assert.equal((await change("PATCH", { fields, version: 2 })).status, 409);
    const res = await change("PATCH", { fields, version: 3, isPublished: true });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).form.fields[0], {
      label: "Contact", type: "email", required: false, placeholder: "", options: [],
    });
  });

  test("archive closes public access without deleting response history", async (t) => {
    seedOrderedResponses();
    t.mock.method(Form, "updateOne", async (filter, changes) => {
      assert.equal(filter._id, mockForm._id);
      assert.ok(changes.$set.archivedAt instanceof Date);
      assert.equal(changes.$set.isPublished, false);
    });
    assert.equal((await change("DELETE")).status, 200);
    t.mock.method(Form, "findById", () => makeQuery({ ...mockForm, archivedAt: new Date(), isPublished: true }));
    assert.equal((await change("PATCH", { isPublished: true })).status, 409);
    const url = `${baseUrl}/api/forms/form-1`;
    assert.equal((await fetch(url)).status, 400);
    assert.equal((await fetch(url + "/respond", { method: "POST" })).status, 400);
    const history = await fetch(url + "/responses", { headers: getHeaders("u-owner") });
    assert.equal((await history.json()).totalCount, 5);
  });

  test("returns the requested page in stable submittedAt and _id order with metadata", async () => {
    seedOrderedResponses();

    const response = await fetch(
      `${baseUrl}/api/forms/form-1/responses?page=2&limit=2`,
      { headers: getHeaders("u-owner") }
    );
    assert.equal(response.status, 200);

    const body = await response.json();
    assert.deepEqual(body.responses.map((item) => item._id), ["r4", "r5"]);
    assert.equal(body.count, 5);
    assert.equal(body.totalCount, 5);
    assert.deepEqual(body.pagination, {
      page: 2,
      currentPage: 2,
      limit: 2,
      totalPages: 3,
      totalCount: 5,
    });
    assert.deepEqual(lastSort, { submittedAt: -1, _id: -1 });
    assert.equal(lastSkip, 2);
    assert.equal(lastLimit, 2);
  });

  test("uses safe defaults for invalid page and limit query values", async () => {
    seedOrderedResponses();

    const response = await fetch(
      `${baseUrl}/api/forms/form-1/responses?page=0&limit=not-a-number`,
      { headers: getHeaders("u-owner") }
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.pagination.currentPage, 1);
    assert.equal(body.pagination.limit, 20);
    assert.equal(body.pagination.totalPages, 1);
    assert.equal(body.responses.length, 5);
  });

  test("caps requested page size at 100", async () => {
    mockResponses = Array.from({ length: 105 }, (_, index) =>
      makeResponse(`r-${index + 1}`, new Date(2026, 0, 1, 0, index).toISOString())
    );

    const response = await fetch(
      `${baseUrl}/api/forms/form-1/responses?limit=500`,
      { headers: getHeaders("u-owner") }
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.responses.length, 100);
    assert.equal(body.pagination.limit, 100);
    assert.equal(body.pagination.totalCount, 105);
    assert.equal(body.pagination.totalPages, 2);
  });

  test("returns an empty response page for out-of-range page numbers", async () => {
    seedOrderedResponses();

    const response = await fetch(
      `${baseUrl}/api/forms/form-1/responses?page=9&limit=2`,
      { headers: getHeaders("u-owner") }
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body.responses, []);
    assert.equal(body.pagination.currentPage, 9);
    assert.equal(body.pagination.totalPages, 3);
    assert.equal(body.totalCount, 5);
  });

  test("returns an empty first page and zero total pages when the form has no responses", async () => {
    mockResponses = [];

    const response = await fetch(`${baseUrl}/api/forms/form-1/responses`, {
      headers: getHeaders("u-owner"),
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body.responses, []);
    assert.equal(body.pagination.currentPage, 1);
    assert.equal(body.pagination.totalPages, 0);
    assert.equal(body.totalCount, 0);
  });

  test("preserves owner and admin access while rejecting another organizer", async () => {
    seedOrderedResponses();

    const forbidden = await fetch(
      `${baseUrl}/api/forms/form-1/responses`,
      { headers: getHeaders("u-other") }
    );
    assert.equal(forbidden.status, 403);

    const allowedAdmin = await fetch(
      `${baseUrl}/api/forms/form-1/responses`,
      { headers: getHeaders("u-admin") }
    );
    assert.equal(allowedAdmin.status, 200);
  });

  test("streams CSV rows from a cursor with proper CSV escaping", async () => {
    mockResponses = [
      makeResponse("r-2", "2026-02-02T12:00:00.000Z", {
        Email: "second@example.test",
        Notes: 'Includes, comma and "quoted" text',
        Choices: ["red", "blue"],
      }),
      makeResponse("r-1", "2026-02-01T12:00:00.000Z", {
        Email: "first@example.test",
        Notes: "Simple note",
        Choices: [],
      }),
    ];
    cursorCalls = 0;
    awaitedQueryCalls = 0;

    const response = await fetch(
      `${baseUrl}/api/forms/form-1/export`,
      { headers: getHeaders("u-owner") }
    );
    const csv = await response.text();

    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/csv/);
    assert.match(response.headers.get("content-disposition"), /responses-form-1\.csv/);
    assert.equal(cursorCalls, 1);
    assert.equal(awaitedQueryCalls, 0, "export must not await a fully materialized query");
    assert.deepEqual(lastSort, { submittedAt: -1, _id: -1 });
    assert.equal(lastCursorOptions.batchSize, 250);
    assert.match(csv, /"Response ID","Date Submitted","Email","Notes","Choices"/);
    assert.match(csv, /"r-2","2026-02-02T12:00:00\.000Z","second@example\.test","Includes, comma and ""quoted"" text","red; blue"/);
    assert.match(csv, /"r-1","2026-02-01T12:00:00\.000Z","first@example\.test","Simple note",""/);
  });

  test("enforces ownership before starting a CSV cursor", async () => {
    seedOrderedResponses();
    cursorCalls = 0;

    const response = await fetch(
      `${baseUrl}/api/forms/form-1/export`,
      { headers: getHeaders("u-other") }
    );

    assert.equal(response.status, 403);
    assert.equal(cursorCalls, 0);
  });
  test("neutralizes spreadsheet formulas in exported participant answers", async () => {
    mockForm.fields.push({ label: "Formula" });
    mockResponses = [
      makeResponse("formula-1", "2026-02-03T12:00:00.000Z", { Formula: "=1+1" }),
      makeResponse("formula-2", "2026-02-02T12:00:00.000Z", { Formula: "+SUM(1,1)" }),
      makeResponse("formula-3", "2026-02-01T12:00:00.000Z", { Formula: "-1+1" }),
      makeResponse("formula-4", "2026-01-31T12:00:00.000Z", { Formula: "@SUM(1,1)" }),
    ];

    try {
      const response = await fetch(`${baseUrl}/api/forms/form-1/export`, {
        headers: getHeaders("u-owner"),
      });
      const csv = await response.text();

      assert.equal(response.status, 200);
      for (const formula of ["=1+1", "+SUM(1,1)", "-1+1", "@SUM(1,1)"]) {
        assert.ok(csv.includes("'" + formula), "expected sanitized CSV value for " + formula);
      }
    } finally {
      mockForm.fields.pop();
    }
  });
});


// Invoke Express router directly without binding TCP ports
async function invokeRouter(method, path, body = {}, user = null) {
  return new Promise((resolve) => {
    const req = {
      method: method.toUpperCase(),
      url: path,
      originalUrl: `/api/forms${path}`,
      body,
      headers: {},
      user,
    };

    const res = {
      statusCode: 200,
      _headers: {},
      setHeader(k, v) {
        this._headers[k.toLowerCase()] = v;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        resolve({ status: this.statusCode, headers: this._headers, data });
      },
      send(data) {
        resolve({ status: this.statusCode, headers: this._headers, data });
      },
    };

    formsRouter.handle(req, res, (err) => {
      if (err) {
        errorHandler(err, req, res, () => {});
      } else {
        resolve({ status: 404, headers: res._headers, data: { success: false, message: "Not found" } });
      }
    });
  });
}

describe("Form & FormResponse Model Validation", () => {
  const validEventId = new mongoose.Types.ObjectId();

  test("accepts all supported field types (text, email, dropdown, checkbox, radio, textarea)", () => {
    const form = new Form({
      event: validEventId,
      title: "Hackathon Registration",
      description: "Please fill out all fields",
      formType: "registration",
      targetAudience: "participants",
      isPublished: true,
      fields: [
        { label: "Full Name", type: "text", required: true, placeholder: "Jane Doe" },
        { label: "Email", type: "email", required: true },
        { label: "T-Shirt Size", type: "dropdown", options: ["S", "M", "L"], required: true },
        { label: "Tracks", type: "checkbox", options: ["AI", "Web3"] },
        { label: "Experience", type: "radio", options: ["Beginner", "Pro"] },
        { label: "Bio", type: "textarea", placeholder: "Tell us about yourself" },
      ],
    });

    const err = form.validateSync();
    assert.equal(err, undefined);
    assert.equal(form.fields.length, 6);
  });

  test("rejects invalid field type", () => {
    const form = new Form({
      event: validEventId,
      title: "Bad Form",
      fields: [{ label: "Secret", type: "password_invalid" }],
    });

    const err = form.validateSync();
    assert.ok(err);
    assert.ok(err.errors["fields.0.type"]);
  });

  test("requires title, event reference, and field label", () => {
    const form = new Form({
      fields: [{ type: "text" }],
    });

    const err = form.validateSync();
    assert.ok(err);
    assert.ok(err.errors.event);
    assert.ok(err.errors.title);
    assert.ok(err.errors["fields.0.label"]);
  });

  test("applies expected schema defaults", () => {
    const form = new Form({
      event: validEventId,
      title: "Default Check",
      fields: [{ label: "Name", type: "text" }],
    });

    assert.equal(form.formType, "custom");
    assert.equal(form.targetAudience, "public");
    assert.equal(form.isPublished, false);
    assert.equal(form.fields[0].required, false);
    assert.deepEqual(form.fields[0].options, []);
  });

  test("FormResponse requires form reference and answers", () => {
    const emptyResponse = new FormResponse({});
    const err = emptyResponse.validateSync();
    assert.ok(err);
    assert.ok(err.errors.form);
    assert.ok(err.errors.answers);
  });
});

describe("Form Public & Response Routes (Offline Mocked)", () => {
  let originals;
  let sentMail;

  beforeEach(() => {
    originals = {
      formFindById: Form.findById,
      formCreate: Form.create,
      formFind: Form.find,
      responseCreate: FormResponse.create,
      responseFind: FormResponse.find,
      eventFindById: Event.findById,
      sendMailHelper: emailService.sendMailHelper,
      aiCreate: openRouterClient.chat.completions.create,
    };
    sentMail = [];
    emailService.sendMailHelper = async (message) => {
      sentMail.push(message);
    };
  });

  afterEach(() => {
    Form.findById = originals.formFindById;
    Form.create = originals.formCreate;
    Form.find = originals.formFind;
    FormResponse.create = originals.responseCreate;
    FormResponse.find = originals.responseFind;
    Event.findById = originals.eventFindById;
    emailService.sendMailHelper = originals.sendMailHelper;
    openRouterClient.chat.completions.create = originals.aiCreate;
  });

  test("GET /api/forms/:formId returns 404 when form does not exist", async () => {
    Form.findById = () => ({
      populate: async () => null,
    });

    const res = await invokeRouter("GET", "/507f1f77bcf86cd799439011");
    assert.equal(res.status, 404);
    assert.equal(res.data.success, false);
  });

  test("GET /api/forms/:formId rejects unpublished forms with 400", async () => {
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        title: "Draft Form",
        isPublished: false,
      }),
    });

    const res = await invokeRouter("GET", "/507f1f77bcf86cd799439011");
    assert.equal(res.status, 400);
    assert.match(res.data.message, /not currently accepting submissions/i);
  });

  test("GET /api/forms/:formId returns published form", async () => {
    const publishedForm = {
      _id: "507f1f77bcf86cd799439011",
      title: "Published Form",
      isPublished: true,
      fields: [{ label: "Name", type: "text", required: true }],
    };
    Form.findById = () => ({
      populate: async () => publishedForm,
    });

    const res = await invokeRouter("GET", "/507f1f77bcf86cd799439011");
    assert.equal(res.status, 200);
    assert.equal(res.data.success, true);
    assert.equal(res.data.form.title, "Published Form");
  });

  test("POST /api/forms/:formId/respond rejects unpublished form", async () => {
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        isPublished: false,
        fields: [],
      }),
    });

    const res = await invokeRouter("POST", "/507f1f77bcf86cd799439011/respond", {
      answers: { Name: "Alice" },
    });
    assert.equal(res.status, 400);
    assert.match(res.data.message, /closed/i);
  });

  test("POST /api/forms/:formId/respond rejects missing answers payload", async () => {
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        isPublished: true,
        fields: [{ label: "Name", type: "text", required: true }],
      }),
    });

    const res = await invokeRouter("POST", "/507f1f77bcf86cd799439011/respond", {});
    assert.equal(res.status, 400);
    assert.match(res.data.message, /valid key-value object/i);
  });

  test("POST /api/forms/:formId/respond rejects malformed non-object or array answers and never persists", async () => {
    let createCalled = false;
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        isPublished: true,
        fields: [{ label: "Name", type: "text", required: false }],
      }),
    });
    FormResponse.create = async () => {
      createCalled = true;
      return {};
    };

    for (const badAnswers of [[], "string-payload", 123, null]) {
      const res = await invokeRouter("POST", "/507f1f77bcf86cd799439011/respond", {
        answers: badAnswers,
      });
      assert.equal(res.status, 400);
      assert.equal(createCalled, false);
    }
  });

  test("POST /api/forms/:formId/respond enforces required fields", async () => {
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        isPublished: true,
        fields: [
          { label: "Full Name", type: "text", required: true },
          { label: "Notes", type: "textarea", required: false },
        ],
      }),
    });

    const res = await invokeRouter("POST", "/507f1f77bcf86cd799439011/respond", {
      answers: { "Full Name": "", Notes: "Optional" },
    });
    assert.equal(res.status, 400);
    assert.match(res.data.message, /Full Name.*required/i);
  });

  test("POST /api/forms/:formId/respond persists valid response without real email", async () => {
    let createdPayload = null;
    let recordedFilter = null;
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        title: "Feedback Form",
        fieldsLocked: true,
        isPublished: true,
        fields: [
          { label: "Full Name", type: "text", required: true },
          { label: "Tracks", type: "checkbox", options: ["AI", "Web3"], required: false },
        ],
        event: {
          title: "WSOC 2026",
          organizer: { email: "org@example.com" },
        },
      }),
    });
    Form.updateOne = async (filter) => {
      recordedFilter = filter;
      return { matchedCount: 1 };
    };
    FormResponse.create = async (payload) => {
      createdPayload = payload;
      return { _id: "resp123", ...payload };
    };
    const res = await invokeRouter("POST", "/507f1f77bcf86cd799439011/respond", {
      answers: { "Full Name": "Ada Lovelace", Tracks: ["AI", "Web3"] },
    });

    assert.equal(res.status, 201);
    assert.equal(res.data.success, true);
    assert.deepEqual(recordedFilter, {
      _id: "507f1f77bcf86cd799439011",
      isPublished: true,
      archivedAt: null,
    });
    assert.equal(createdPayload.form, "507f1f77bcf86cd799439011");
    assert.deepEqual(createdPayload.answers, {
      "Full Name": "Ada Lovelace",
      Tracks: ["AI", "Web3"],
    });
    assert.deepEqual(sentMail, [{
      to: "org@example.com",
      subject: "New Form Response: WSOC 2026",
      text: "Someone submitted a new response to your form: Feedback Form.",
    }]);
  });

  test("POST /api/forms/:formId/respond rejects locked form closed or archived before commit (#380)", async () => {
    let createCalled = false;
    let recordedFilter = null;
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        __v: 2,
        title: "Locked Form",
        fieldsLocked: true,
        isPublished: true,
        archivedAt: null,
        fields: [{ label: "Full Name", type: "text", required: true }],
      }),
    });
    Form.updateOne = async (filter) => {
      recordedFilter = filter;
      return { matchedCount: 0 };
    };
    FormResponse.create = async () => {
      createCalled = true;
      return {};
    };

    const res = await invokeRouter("POST", "/507f1f77bcf86cd799439011/respond", {
      answers: { "Full Name": "Ada Lovelace" },
    });

    assert.equal(res.status, 409);
    assert.deepEqual(recordedFilter, {
      _id: "507f1f77bcf86cd799439011",
      isPublished: true,
      archivedAt: null,
    });
    assert.equal(createCalled, false);
  });

  test("POST /api/forms/:formId/respond checks version on unlocked form and rejects concurrent close (#380)", async () => {
    let createCalled = false;
    let recordedFilter = null;
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        __v: 4,
        title: "Unlocked Form",
        fieldsLocked: false,
        isPublished: true,
        archivedAt: null,
        fields: [{ label: "Full Name", type: "text", required: true }],
      }),
    });
    Form.updateOne = async (filter) => {
      recordedFilter = filter;
      return { matchedCount: 0 };
    };
    FormResponse.create = async () => {
      createCalled = true;
      return {};
    };

    const res = await invokeRouter("POST", "/507f1f77bcf86cd799439011/respond", {
      answers: { "Full Name": "Grace Hopper" },
    });

    assert.equal(res.status, 409);
    assert.deepEqual(recordedFilter, {
      _id: "507f1f77bcf86cd799439011",
      __v: 4,
      isPublished: true,
      archivedAt: null,
    });
    assert.equal(createCalled, false);
  });
});

describe("Required dropdown/radio option validation (#191)", () => {
  let server;
  let baseUrl;
  const validEventId = new mongoose.Types.ObjectId();
  const owner = { _id: "u-owner", role: "organizer", email: "owner@forms.test", isVerified: true };
  const legacyForm = {
    _id: "form-1",
    __v: 3,
    title: "Legacy",
    event: { _id: "event-1", organizer: "u-owner" },
    isPublished: false,
    fields: [{ label: "Size", type: "dropdown", required: true, options: [] }],
  };
  const originals = { userFindById: User.findById, formFindById: Form.findById };

  before(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars";
    User.findById = (id) => makeQuery(id?.toString() === "u-owner" ? owner : null);
    const app = express();
    app.use(express.json());
    app.use("/api/forms", formsRouter);
    app.use(errorHandler);
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, "127.0.0.1", () => {
        baseUrl = "http://127.0.0.1:" + server.address().port;
        resolve();
      });
    });
  });

  after(async () => {
    User.findById = originals.userFindById;
    Form.findById = originals.formFindById;
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  const authHeaders = () => ({
    Authorization: "Bearer " + jwt.sign({ id: "u-owner" }, process.env.JWT_SECRET, { expiresIn: "1h" }),
    "Content-Type": "application/json",
  });
  const makeForm = (fields) => new Form({ event: validEventId, title: "Choices", fields });

  test("model rejects choice fields with empty, blank or duplicate options", async () => {
    for (const type of ["dropdown", "radio", "checkbox"]) {
      for (const options of [[], ["", "  "], ["   "], ["A", " A "]]) {
        const err = await makeForm([{ label: "Pick", type, required: true, options }]).validate()
          .then(() => null, (e) => e);
        assert.ok(err, type + " " + JSON.stringify(options));
        assert.ok(err.errors["fields.0.options"], type + " " + JSON.stringify(options));
      }
    }
  });

  test("model accepts valid choice options and non-choice fields without options", async () => {
    await makeForm([
      { label: "Size", type: "dropdown", required: true, options: ["S", "M"] },
      { label: "Level", type: "radio", required: true, options: ["Beginner"] },
      { label: "Name", type: "text", required: true, options: [] },
    ]).validate();
  });

  test("create route rejects required dropdown/radio fields without usable options", async (t) => {
    t.mock.method(Event, "findById", () => makeQuery({ _id: "event-1", organizer: "u-owner" }));
    const create = t.mock.method(Form, "create", async (payload) => payload);
    const post = (fields) => fetch(baseUrl + "/api/forms/event/event-1", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ title: "Choices", isPublished: true, fields }),
    });

    for (const type of ["dropdown", "radio"]) {
      for (const options of [[], ["", "   "], ["  "], undefined]) {
        const res = await post([{ label: "Size", type, required: true, options }]);
        assert.equal(res.status, 400, type + " " + JSON.stringify(options));
      }
    }
    const empty = await post([{ label: "Size", type: "dropdown", required: true, options: [] }]);
    assert.match((await empty.json()).message, /Size/);
    assert.equal(create.mock.callCount(), 0);

    const ok = await post([
      { label: "Size", type: "dropdown", required: true, options: ["S", "M"] },
      { label: "Level", type: "radio", required: true, options: ["Beginner"] },
    ]);
    assert.equal(ok.status, 201);
    assert.equal(create.mock.callCount(), 1);
  });

  test("update route rejects replacing fields with a blank-only required radio", async (t) => {
    t.mock.method(Form, "findById", () => makeQuery({ ...legacyForm, fields: [{ label: "Q", type: "text" }] }));
    const update = t.mock.method(Form, "findOneAndUpdate", async () => ({}));
    const res = await fetch(baseUrl + "/api/forms/form-1", {
      method: "PATCH",
      headers: authHeaders(),
      body: JSON.stringify({ fields: [{ label: "Level", type: "radio", required: true, options: [" "] }] }),
    });
    assert.equal(res.status, 400);
    assert.equal(update.mock.callCount(), 0);
  });

  test("publishing a legacy form whose required dropdown has no options is rejected", async (t) => {
    t.mock.method(Form, "findById", () => makeQuery(legacyForm));
    const update = t.mock.method(Form, "findOneAndUpdate", async () => ({ isPublished: true }));
    const res = await fetch(baseUrl + "/api/forms/form-1", {
      method: "PATCH",
      headers: authHeaders(),
      body: JSON.stringify({ isPublished: true, version: 3 }),
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).message, /Size/);
    assert.equal(update.mock.callCount(), 0);
  });
});
