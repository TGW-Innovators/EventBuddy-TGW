const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { extractText } = require("../utils/textExtractor");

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
});
