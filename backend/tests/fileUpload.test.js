const { test, describe } = require("node:test");
const assert = require("node:assert");
const {
  validateFileContent,
  validateImageContent,
  validatePptxZipStructure,
  MAX_SUBMISSION_FILE_SIZE,
  submissionUploadPolicy,
} = require("../middlewares/fileUpload");

/**
 * Builds a minimal uncompressed (store=0) ZIP buffer in memory for testing
 * Central Directory validation without external archive dependencies.
 */
function buildZipBuffer(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const dataBuf = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data || "", "utf8");
    const declaredCompressedSize =
      entry.compressedSize !== undefined ? entry.compressedSize : dataBuf.length;
    const declaredUncompressedSize =
      entry.uncompressedSize !== undefined ? entry.uncompressedSize : dataBuf.length;

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(0, 8); // compression method: store
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(0, 14); // crc32 (unchecked by structural inspector)
    localHeader.writeUInt32LE(dataBuf.length, 18); // compressed size
    localHeader.writeUInt32LE(dataBuf.length, 22); // uncompressed size
    localHeader.writeUInt16LE(nameBuf.length, 26); // file name len
    localHeader.writeUInt16LE(0, 28); // extra field len
    nameBuf.copy(localHeader, 30);

    const cdHeader = Buffer.alloc(46 + nameBuf.length);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4); // version made by
    cdHeader.writeUInt16LE(20, 6); // version needed
    cdHeader.writeUInt16LE(0, 8); // flags
    cdHeader.writeUInt16LE(0, 10); // compression
    cdHeader.writeUInt16LE(0, 12); // mod time
    cdHeader.writeUInt16LE(0, 14); // mod date
    cdHeader.writeUInt32LE(0, 16); // crc32
    cdHeader.writeUInt32LE(declaredCompressedSize, 20);
    cdHeader.writeUInt32LE(declaredUncompressedSize, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30); // extra len
    cdHeader.writeUInt16LE(0, 32); // comment len
    cdHeader.writeUInt16LE(0, 34); // disk start
    cdHeader.writeUInt16LE(0, 36); // internal attrs
    cdHeader.writeUInt32LE(0, 38); // external attrs
    cdHeader.writeUInt32LE(offset, 42); // local header offset
    nameBuf.copy(cdHeader, 46);

    localParts.push(localHeader, dataBuf);
    cdParts.push(cdHeader);
    offset += localHeader.length + dataBuf.length;
  }

  const cdBuffer = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // cd disk number
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

describe("File Upload Security & Magic-Byte Validation Tests", () => {
  test("validateFileContent accepts valid PDF file buffer", (t, done) => {
    const pdfHeader = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]); // %PDF-1.7
    const req = {
      file: {
        originalname: "project_proposal.pdf",
        mimetype: "application/pdf",
        buffer: pdfHeader,
      },
    };
    const res = {};

    validateFileContent(req, res, (err) => {
      assert.strictEqual(err, undefined);
      done();
    });
  });

  test("validateFileContent accepts valid PPTX OOXML ZIP container", (t, done) => {
    const validPptx = buildZipBuffer([
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "_rels/.rels", data: "<Relationships/>" },
      { name: "ppt/presentation.xml", data: "<p:presentation/>" },
    ]);
    const req = {
      file: {
        originalname: "presentation.pptx",
        mimetype: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        buffer: validPptx,
      },
    };
    const res = {};

    validateFileContent(req, res, (err) => {
      assert.strictEqual(err, undefined);
      done();
    });
  });

  test("validateFileContent rejects spoofed 4-byte-only PK\\x03\\x04 PPTX header", (t, done) => {
    const fakePptxHeader = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);
    const req = {
      file: {
        originalname: "fake_deck.pptx",
        mimetype: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        buffer: fakePptxHeader,
      },
    };
    const res = {};

    validateFileContent(req, res, (err) => {
      assert.ok(err);
      assert.strictEqual(err.statusCode, 400);
      assert.match(err.message, /does not match its \.pptx extension/i);
      done();
    });
  });

  test("validateFileContent rejects generic ZIP archive disguised as .pptx (missing ppt/presentation.xml)", (t, done) => {
    const nonPptxZip = buildZipBuffer([
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "_rels/.rels", data: "<Relationships/>" },
      { name: "word/document.xml", data: "<w:document/>" },
    ]);
    const req = {
      file: {
        originalname: "wrong_ooxml.pptx",
        mimetype: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        buffer: nonPptxZip,
      },
    };
    const res = {};

    validateFileContent(req, res, (err) => {
      assert.ok(err);
      assert.strictEqual(err.statusCode, 400);
      assert.match(err.message, /Missing mandatory PPTX OOXML entry/i);
      done();
    });
  });

  test("validateFileContent rejects PPTX archive with path-traversal entry names", (t, done) => {
    const traversalZip = buildZipBuffer([
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "_rels/.rels", data: "<Relationships/>" },
      { name: "ppt/presentation.xml", data: "<p:presentation/>" },
      { name: "../../etc/passwd", data: "root:x:0:0" },
    ]);
    const req = {
      file: {
        originalname: "traversal.pptx",
        mimetype: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        buffer: traversalZip,
      },
    };
    const res = {};

    validateFileContent(req, res, (err) => {
      assert.ok(err);
      assert.strictEqual(err.statusCode, 400);
      assert.match(err.message, /Unsafe archive entry path/i);
      done();
    });
  });

  test("validatePptxZipStructure rejects potential ZIP bomb declaring >100MB uncompressed size without inflating", () => {
    const zipBomb = buildZipBuffer([
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "_rels/.rels", data: "<Relationships/>" },
      {
        name: "ppt/presentation.xml",
        data: "tiny",
        compressedSize: 4,
        uncompressedSize: 200 * 1024 * 1024,
      },
    ]);

    const result = validatePptxZipStructure(zipBomb);
    assert.strictEqual(result.valid, false);
    assert.match(result.reason, /exceeds safety ceiling/i);
  });

  test("validateFileContent rejects extension/MIME mismatch", (t, done) => {
    const pdfHeader = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    const req = {
      file: {
        originalname: "deck.pdf",
        mimetype: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        buffer: pdfHeader,
      },
    };
    const res = {};

    validateFileContent(req, res, (err) => {
      assert.ok(err);
      assert.strictEqual(err.statusCode, 400);
      assert.match(err.message, /MIME type do not match/i);
      done();
    });
  });

  test("validateFileContent rejects spoofed file with fake .pdf extension", (t, done) => {
    // An executable / script disguised as PDF
    const fakePdfBuffer = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]); // MZ executable signature
    const req = {
      file: {
        originalname: "malicious.pdf",
        mimetype: "application/pdf",
        buffer: fakePdfBuffer,
      },
    };
    const res = {};

    validateFileContent(req, res, (err) => {
      assert.ok(err);
      assert.strictEqual(err.statusCode, 400);
      assert.match(err.message, /does not match its \.pdf extension/i);
      done();
    });
  });

  test("validateFileContent rejects missing or empty file", (t, done) => {
    const req = { file: null };
    const res = {};

    validateFileContent(req, res, (err) => {
      assert.ok(err);
      assert.strictEqual(err.statusCode, 400);
      assert.match(err.message, /no file was uploaded/i);
      done();
    });
  });

  test("validateImageContent accepts genuine JPEG file buffer", (t, done) => {
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
    const req = {
      file: {
        originalname: "banner.jpg",
        mimetype: "image/jpeg",
        buffer: jpegBuffer,
      },
    };
    const res = {};

    validateImageContent(req, res, (err) => {
      assert.strictEqual(err, undefined);
      done();
    });
  });

  test("validateImageContent accepts genuine PNG file buffer", (t, done) => {
    const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const req = {
      file: {
        originalname: "banner.png",
        mimetype: "image/png",
        buffer: pngBuffer,
      },
    };
    const res = {};

    validateImageContent(req, res, (err) => {
      assert.strictEqual(err, undefined);
      done();
    });
  });

  test("validateImageContent accepts genuine GIF file buffer", (t, done) => {
    const gifBuffer = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x20, 0x00, 0x20, 0x00, 0x80, 0x00]); // GIF89a
    const req = {
      file: {
        originalname: "animation.gif",
        mimetype: "image/gif",
        buffer: gifBuffer,
      },
    };
    const res = {};

    validateImageContent(req, res, (err) => {
      assert.strictEqual(err, undefined);
      done();
    });
  });

  test("validateImageContent accepts genuine WebP file buffer", (t, done) => {
    // RIFF (offset 0) + size (offset 4) + WEBP (offset 8)
    const webpBuffer = Buffer.concat([
      Buffer.from([0x52, 0x49, 0x46, 0x46]), // RIFF
      Buffer.from([0x24, 0x00, 0x00, 0x00]), // chunk size
      Buffer.from("WEBP", "ascii"),          // WEBP
    ]);
    const req = {
      file: {
        originalname: "hero.webp",
        mimetype: "image/webp",
        buffer: webpBuffer,
      },
    };
    const res = {};

    validateImageContent(req, res, (err) => {
      assert.strictEqual(err, undefined);
      done();
    });
  });

  test("validateImageContent rejects script disguised as an image", (t, done) => {
    const maliciousScriptBuffer = Buffer.from("<?php echo 'malicious code'; ?> // padding to reach 12 bytes");
    const req = {
      file: {
        originalname: "exploit.png",
        mimetype: "image/png",
        buffer: maliciousScriptBuffer,
      },
    };
    const res = {};

    validateImageContent(req, res, (err) => {
      assert.ok(err);
      assert.strictEqual(err.statusCode, 400);
      assert.match(err.message, /does not match image format/i);
      done();
    });
  });
});


describe("Submission upload policy", () => {
  test("backend upload limit and accepted MIME types come from the shared policy", () => {
    assert.strictEqual(MAX_SUBMISSION_FILE_SIZE, 10 * 1024 * 1024);
    assert.deepStrictEqual(submissionUploadPolicy.allowedExtensions, ["pdf", "pptx"]);
    assert.deepStrictEqual(Object.keys(submissionUploadPolicy.allowedMimeTypes), ["pdf", "pptx"]);
  });
});
