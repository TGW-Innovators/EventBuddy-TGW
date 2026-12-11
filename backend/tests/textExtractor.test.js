const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { extractText } = require("../utils/textExtractor");
const PDFDocument = require("pdfkit");

const fs = require("node:fs");

function createPdfFixture() {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument();
    const chunks = [];

    document.on("data", (chunk) => chunks.push(chunk));
    document.on("error", reject);
    document.on("end", () => resolve(Buffer.concat(chunks)));

    document.text("EventBuddy successful PDF extraction test");
    document.end();
  });
}

describe("Document text extraction", () => {
  test("rejects unsupported formats", async () => {
    const result = await extractText(
      Buffer.from("content"),
      "submission.docx"
    );

    assert.equal(result.success, false);
    assert.equal(result.text, "");
    assert.match(result.error, /Unsupported file format/);
  });

  test("rejects empty buffers", async () => {
    const result = await extractText(
      Buffer.alloc(0),
      "submission.pdf"
    );

    assert.equal(result.success, false);
    assert.equal(result.text, "");
    assert.match(result.error, /empty or invalid/i);
  });

  test("rejects invalid buffers", async () => {
    const result = await extractText(null, "submission.pdf");

    assert.equal(result.success, false);
    assert.equal(result.text, "");
    assert.match(result.error, /empty or invalid/i);
  });

  test("reports PDF parser failures explicitly", async () => {
    const result = await extractText(
      Buffer.from("not a valid PDF"),
      "submission.pdf"
    );

    assert.equal(result.success, false);
    assert.equal(result.text, "");
    assert.match(result.error, /PDF text extraction failed/i);
  });

  test("reports PPTX parser failures explicitly", async () => {
    const result = await extractText(
      Buffer.from("not a valid PPTX"),
      "submission.pptx"
    );

    assert.equal(result.success, false);
    assert.equal(result.text, "");
    assert.match(
      result.error,
      /PPTX text extraction failed|no extractable text/i
    );
  });
  test("extracts text successfully from a valid PDF", async () => {
    const result = await extractText(
      await createPdfFixture(),
      "submission.pdf"
    );

    assert.equal(result.success, true);
    assert.match(result.text, /EventBuddy successful PDF extraction test/);
    assert.equal(result.error, null);
  });

  test("extracts text successfully from a valid PPTX", async () => {
    const result = await extractText(
      fs.readFileSync(require("node:path").join(__dirname, "fixtures", "valid-text.pptx")),
      "submission.pptx"
    );

    assert.equal(result.success, true);
    assert.match(result.text, /EventBuddy successful PPTX extraction test/);
    assert.equal(result.error, null);
  });
});
