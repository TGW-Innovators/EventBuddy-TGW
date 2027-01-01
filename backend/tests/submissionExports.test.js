const { describe, it, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const ExcelJS = require("exceljs");
const Event = require("../models/Event");
const Submission = require("../models/Submission");
const router = require("../routes/submissions");

const submission = (overrides = {}) => ({
  projectTitle: 'Smart "Bin", v2',
  teamName: "Team A",
  participant: { name: "Asha", email: "asha@example.com" },
  aiScore: 0,
  shortlistStatus: "shortlisted",
  submittedAt: new Date("2027-01-01T00:00:00.000Z"),
  ...overrides,
});

async function runExport(format, rows, userId = "owner") {
  mock.method(Event, "findById", async () => ({ organizer: "owner", title: "Demo" }));
  mock.method(Submission, "countDocuments", async () => rows.length);
  const find = mock.method(Submission, "find", () => {
    const query = {
      populate: () => query,
      cursor: () => (async function* () { yield* rows; })(),
    };
    return query;
  });

  const handler = router.stack
    .find((layer) => layer.route?.path === `/event/:eventId/export/${format}`)
    .route.stack.at(-1).handle;

  const res = new PassThrough();
  const chunks = [];
  res.setHeader = () => {};
  res.on("data", (chunk) => chunks.push(chunk));

  let error;
  const finished = new Promise((resolve) => {
    res.on("end", resolve);
    handler(
      { params: { eventId: "event1" }, user: { role: "organizer", _id: userId } },
      res,
      (err) => { error = err; resolve(); }
    );
  });
  await finished;

  return { body: Buffer.concat(chunks), error, find };
}

describe("Submission exports stream from a cursor", () => {
  afterEach(() => mock.restoreAll());

  it("CSV escapes quotes and keeps a zero score", async () => {
    const { body } = await runExport("csv", [submission()]);
    const lines = body.toString().trimEnd().split("\n");
    assert.equal(lines.length, 2);
    assert.ok(lines[1].startsWith('"Smart ""Bin"", v2","Team A","Asha"'));
    assert.ok(lines[1].includes(',0,"N/A",shortlisted,'));
  });

  it("CSV with no submissions has only the header", async () => {
    const { body } = await runExport("csv", []);
    assert.equal(body.toString().trimEnd().split("\n").length, 1);
  });

  it("XLSX contains a header and one row per submission", async () => {
    const { body } = await runExport("xlsx", [submission(), submission({ projectTitle: "Second" })]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(body);
    const sheet = workbook.getWorksheet("Submissions Report");
    assert.equal(sheet.rowCount, 3);
    assert.equal(sheet.getRow(3).getCell(1).value, "Second");
  });

  for (const rows of [[], [submission()]]) {
    it(`PDF is produced for ${rows.length} submissions`, async () => {
      const { body } = await runExport("pdf", rows);
      assert.equal(body.subarray(0, 5).toString(), "%PDF-");
      assert.ok(body.toString("latin1").trimEnd().endsWith("%%EOF"));
    });
  }

  for (const format of ["csv", "xlsx", "pdf"]) {
    it(`${format} rejects another organizer before reading submissions`, async () => {
      const { error, find } = await runExport(format, [submission()], "someone-else");
      assert.equal(error.statusCode, 403);
      assert.equal(find.mock.callCount(), 0);
    });
  }
});
