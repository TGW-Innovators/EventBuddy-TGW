import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  validateSubmissionFile,
  submissionUploadPolicy,
} from "../src/utils/submissionUpload.js";

describe("submission upload policy", () => {
  test("accepts every supported extension regardless of case", () => {
    for (const extension of submissionUploadPolicy.allowedExtensions) {
      assert.equal(
        validateSubmissionFile({ name: `deliverable.${extension.toUpperCase()}`, size: 1024 }),
        null
      );
    }
  });

  test("rejects DOCX and ZIP before upload", () => {
    for (const extension of ["docx", "zip"]) {
      assert.match(
        validateSubmissionFile({ name: `deliverable.${extension}`, size: 1024 }),
        /Allowed formats: PDF, PPTX/
      );
    }
  });

  test("accepts files exactly at the 10 MB boundary", () => {
    assert.equal(
      validateSubmissionFile({
        name: "deliverable.pdf",
        size: submissionUploadPolicy.maxFileSizeBytes,
      }),
      null
    );
  });

  test("rejects files larger than 10 MB", () => {
    assert.match(
      validateSubmissionFile({
        name: "deliverable.pptx",
        size: submissionUploadPolicy.maxFileSizeBytes + 1,
      }),
      /10 MB/
    );
  });

  test("rejects a missing file", () => {
    assert.match(validateSubmissionFile(null), /select a file/i);
  });

  test("exposes the same 10 MB PDF/PPTX policy expected by the API", () => {
    assert.deepEqual(submissionUploadPolicy.allowedExtensions, ["pdf", "pptx"]);
    assert.equal(submissionUploadPolicy.maxFileSizeBytes, 10 * 1024 * 1024);
    assert.deepEqual(Object.keys(submissionUploadPolicy.allowedMimeTypes), ["pdf", "pptx"]);
  });
});
