const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const { finished } = require("node:stream/promises");
const ExcelJS = require("exceljs");
const { extractText } = require("../utils/textExtractor");
const Event = require("../models/Event");
const Round = require("../models/Round");
const Track = require("../models/Track");
const Submission = require("../models/Submission");
const router = require("../routes/submissions");

const id = (n) => n.toString(16).padStart(24, "0");
const eventId = id(1);
const foreignEventId = id(2);
const organizerId = id(3);
const round1 = id(4);
const round2 = id(5);
const foreignRound = id(6);
const track1 = id(7);
const track2 = id(8);
const foreignTrack = id(9);

function submission(projectTitle, round, trackId, shortlistStatus, event = eventId) {
  return {
    event, round, track: trackId ? { _id: trackId, name: "Track" } : null,
    projectTitle, shortlistStatus, aiScore: 80, submittedAt: new Date("2026-01-01"),
  };
}

const submissions = [
  submission("Project Alpha", round1, track1, "shortlisted"),
  submission("Project Bravo", round1, track1, "rejected"),
  submission("Project Charlie", round1, track2, "shortlisted"),
  submission("Project Delta", round2, track1, "shortlisted"),
  submission("Project Echo", null, null, "pending"),
  submission("Project Foreign", foreignRound, foreignTrack, "shortlisted", foreignEventId),
];

const csvHeaders = "Project Title,Team Name,Lead Name,Lead Email,Track,Overall Score,Domain,Shortlist Status,Date Submitted";
const xlsxHeaders = ["Project Title", "Team Name", "Lead Name", "Lead Email", "Track", "Overall AI Score", "Technical Score (1-10)", "Design Score (1-10)", "Viability Score (1-10)", "AI Domain Classification", "Shortlist Status", "Submission Date"];

async function exportWith(t, format, query, user = { _id: organizerId, role: "organizer" }) {
  const handler = router.stack.find(
    ({ route }) => route?.path === `/event/:eventId/export/${format}` && route.methods.get
  ).route.stack.at(-1).handle;

  t.mock.method(Event, "findById", async () => ({ _id: eventId, organizer: organizerId, title: "Test event" }));
  const roundLookup = t.mock.method(Round, "exists", async (filter) =>
    filter.event === eventId && [round1, round2].includes(filter._id.$eq) ? { _id: filter._id.$eq } : null);
  const trackLookup = t.mock.method(Track, "exists", async (filter) =>
    filter.event === eventId && [track1, track2].includes(filter._id.$eq) ? { _id: filter._id.$eq } : null);
  const find = t.mock.method(Submission, "find", (filter) => ({
    populate: () => ({ populate: async () => submissions.filter((row) =>
      row.event === filter.event &&
      (!filter.round || row.round === filter.round.$eq) &&
      (!filter.track || row.track?._id === filter.track.$eq) &&
      (!filter.shortlistStatus || row.shortlistStatus === filter.shortlistStatus)
    ) }),
  }));

  const response = new PassThrough();
  const chunks = [];
  const headers = {};
  response.on("data", (chunk) => chunks.push(chunk));
  response.setHeader = (name, value) => { headers[name] = value; };
  response.statusCode = 200;
  response.status = (code) => { response.statusCode = code; return response; };
  response.send = (content) => response.end(content);
  const done = finished(response);

  let error;
  await handler({ params: { eventId }, query, user }, response, (err) => { error = err; });
  if (error) response.end();
  await done;

  return { error, headers, status: response.statusCode, body: Buffer.concat(chunks), find, roundLookup, trackLookup };
}

async function assertExportContents(format, body, expected) {
  if (format === "csv") {
    const [header, ...rows] = body.toString().trimEnd().split("\n");
    assert.equal(header, csvHeaders);
    assert.deepEqual(rows.map((row) => row.split(",")[0]), expected.map((row) => `"${row.projectTitle}"`));
  } else if (format === "xlsx") {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(body);
    const sheet = workbook.getWorksheet("Submissions Report");
    assert.deepEqual(sheet.getRow(1).values.slice(1), xlsxHeaders);
    assert.equal(sheet.rowCount, expected.length + 1);
    assert.deepEqual(sheet.getColumn(1).values.slice(2), expected.map((row) => row.projectTitle));
  } else {
    const result = await extractText(body, "shortlist.pdf");
    assert.equal(result.success, true, result.error);
    assert.ok(result.text.includes(`Shortlisted Finalists (${expected.length} total)`));
    for (const row of submissions) {
      assert.equal(result.text.includes(row.projectTitle), expected.includes(row), row.projectTitle);
    }
    if (!expected.length) assert.match(result.text, /No shortlisted submissions match this export/);
  }
}

const scopes = [
  ["no filters", {}, {}, [0, 1, 2, 3, 4]],
  ["empty filters", { roundId: "", trackId: "" }, {}, [0, 1, 2, 3, 4]],
  ["round only", { roundId: round1 }, { round: { $eq: round1 } }, [0, 1, 2]],
  ["track only", { trackId: track1 }, { track: { $eq: track1 } }, [0, 1, 3]],
  ["round and track", { roundId: round1, trackId: track1 }, { round: { $eq: round1 }, track: { $eq: track1 } }, [0, 1]],
  ["no matching rows", { roundId: round2, trackId: track2 }, { round: { $eq: round2 }, track: { $eq: track2 } }, []],
];

for (const format of ["csv", "xlsx", "pdf"]) {
  describe(`${format.toUpperCase()} submission exports (#389)`, () => {
    for (const [name, query, filter, indices] of scopes) {
      test(`exports the expected records with ${name}`, async (t) => {
        const result = await exportWith(t, format, query);
        assert.equal(result.error, undefined);
        assert.equal(result.status, 200);
        const expectedFilter = { event: eventId, ...filter, ...(format === "pdf" && { shortlistStatus: "shortlisted" }) };
        assert.equal(result.find.mock.callCount(), 1);
        assert.deepEqual(result.find.mock.calls[0].arguments, [expectedFilter]);
        assert.deepEqual(result.roundLookup.mock.calls.map((call) => call.arguments[0]), query.roundId ? [{ _id: { $eq: query.roundId }, event: eventId }] : []);
        assert.deepEqual(result.trackLookup.mock.calls.map((call) => call.arguments[0]), query.trackId ? [{ _id: { $eq: query.trackId }, event: eventId }] : []);
        const expected = indices.map((index) => submissions[index]).filter((row) => format !== "pdf" || row.shortlistStatus === "shortlisted");
        await assertExportContents(format, result.body, expected);
      });
    }

    for (const [field, foreignId, model] of [["roundId", foreignRound, "round"], ["trackId", foreignTrack, "track"]]) {
      for (const [name, value] of [["cross-event", foreignId], ["nonexistent", id(99)], ["malformed", "not-an-id"], ["repeated", [foreignId, foreignId]], ["operator", { $ne: foreignId }]]) {
        test(`rejects ${name} ${model} filters before exporting`, async (t) => {
          const result = await exportWith(t, format, { [field]: value });
          assert.equal(result.error?.statusCode, 400);
          assert.equal(result.error.message, `Invalid ${model} for this event.`);
          assert.equal(result.find.mock.callCount(), 0);
          assert.deepEqual(result.headers, {});
          assert.equal(result.body.length, 0);
          if (name !== "cross-event" && name !== "nonexistent") {
            assert.equal(result.roundLookup.mock.callCount(), 0);
            assert.equal(result.trackLookup.mock.callCount(), 0);
          }
        });
      }
    }

    test("checks event ownership before looking up filters", async (t) => {
      const result = await exportWith(t, format, { roundId: round1 }, { _id: id(99), role: "organizer" });
      assert.equal(result.error?.statusCode, 403);
      assert.equal(result.roundLookup.mock.callCount(), 0);
      assert.equal(result.find.mock.callCount(), 0);
    });
  });
}
