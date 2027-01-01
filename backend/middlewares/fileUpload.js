const multer = require("multer");
const { AppError } = require("../utils/errorHandler");
const submissionUploadPolicy = require("../../shared/submissionUploadPolicy.json");

const MAX_SUBMISSION_FILE_SIZE = submissionUploadPolicy.maxFileSizeBytes;
const ALLOWED_SUBMISSION_MIMES = Object.values(submissionUploadPolicy.allowedMimeTypes);

// Use memory storage so we can inspect the buffer before writing to disk
const storage = multer.memoryStorage();

// Multer instance with size limit
const upload = multer({
  storage,
  limits: {
    fileSize: MAX_SUBMISSION_FILE_SIZE,
  },
  fileFilter: (req, file, cb) => {
    // Quick MIME type check (first line of defence)
    if (!ALLOWED_SUBMISSION_MIMES.includes(file.mimetype)) {
      return cb(
        new AppError(
          "Only PDF and PPTX files up to 10 MB are allowed for submission.",
          400
        ),
        false
      );
    }
    cb(null, true);
  },
});

// Banner upload — accepts common image formats, 5 MB limit
const bannerUpload = multer({
  storage,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB
  },
  fileFilter: (req, file, cb) => {
    const allowedMimes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (!allowedMimes.includes(file.mimetype)) {
      return cb(
        new AppError("Only JPEG, PNG, WebP, and GIF images are allowed for banners.", 400),
        false
      );
    }
    cb(null, true);
  },
});

const MAX_ZIP_ENTRIES = 5000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MB safety ceiling
const MAX_ZIP_COMPRESSION_RATIO = 100;
const REQUIRED_PPTX_ENTRIES = [
  "[Content_Types].xml",
  "_rels/.rels",
  "ppt/presentation.xml",
];

const EXPECTED_DOC_MIMES = {
  pdf: "application/pdf",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const EXPECTED_IMAGE_MIMES = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

/**
 * Inspects a ZIP archive's End of Central Directory and Central Directory headers
 * without decompressing any payloads. Rejects malformed archives, ZIP bombs
 * (excessive entry counts, uncompressed size > 100 MB, or extreme compression ratios),
 * path-traversal entry names, and archives missing core OOXML PPTX entries.
 *
 * @param {Buffer} buffer
 * @returns {{ valid: boolean, reason?: string, entries?: string[] }}
 */
const validatePptxZipStructure = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    return { valid: false, reason: "Archive buffer is too small." };
  }

  // Must begin with local file header PK\x03\x04 (0x04034b50 LE)
  if (buffer.readUInt32LE(0) !== 0x04034b50) {
    return { valid: false, reason: "Missing ZIP local file header." };
  }

  // Locate EOCD record (PK\x05\x06 -> 0x06054b50 LE)
  const minOffset = Math.max(0, buffer.length - 22 - 0xffff);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buffer.length) {
        eocdOffset = i;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    return { valid: false, reason: "Missing ZIP End of Central Directory." };
  }

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdDiskNumber = buffer.readUInt16LE(eocdOffset + 6);
  const diskEntries = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdDiskNumber !== 0 || diskEntries !== totalEntries) {
    return { valid: false, reason: "Multi-disk ZIP archives are not supported." };
  }

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return { valid: false, reason: "ZIP64 sentinel values exceed 10 MB upload bounds." };
  }

  if (totalEntries < REQUIRED_PPTX_ENTRIES.length || totalEntries > MAX_ZIP_ENTRIES) {
    return { valid: false, reason: "ZIP archive entry count is out of bounds." };
  }

  const cdEnd = cdOffset + cdSize;
  if (cdSize === 0 || cdEnd > eocdOffset) {
    return { valid: false, reason: "ZIP Central Directory bounds are invalid." };
  }

  const entrySet = new Set();
  let totalUncompressed = 0;
  let pos = cdOffset;
  let parsed = 0;

  while (parsed < totalEntries && pos + 46 <= cdEnd) {
    if (buffer.readUInt32LE(pos) !== 0x02014b50) {
      return { valid: false, reason: "Corrupt ZIP Central Directory header." };
    }

    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);

    const recordEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdEnd || nameLen === 0) {
      return { valid: false, reason: "Invalid ZIP Central Directory entry length." };
    }

    if (localHeaderOffset >= cdOffset) {
      return { valid: false, reason: "Invalid local header offset inside ZIP." };
    }

    const rawName = buffer.toString("utf8", pos + 46, pos + 46 + nameLen);
    if (
      rawName.includes("\0") ||
      /^[\\/]/.test(rawName) ||
      /^[a-zA-Z]:/.test(rawName) ||
      /(^|[\\/])\.\.([\\/]|$)/.test(rawName)
    ) {
      return { valid: false, reason: "Unsafe archive entry path detected." };
    }

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      return { valid: false, reason: "Archive uncompressed size exceeds safety ceiling." };
    }

    if (
      uncompressedSize > 1024 * 1024 &&
      (compressedSize === 0 || uncompressedSize / compressedSize > MAX_ZIP_COMPRESSION_RATIO)
    ) {
      return { valid: false, reason: "Archive compression ratio exceeds safety ceiling." };
    }

    const normalizedName = rawName.replace(/\\/g, "/").replace(/^\.\//, "");
    entrySet.add(normalizedName);

    pos = recordEnd;
    parsed++;
  }

  if (parsed !== totalEntries || pos !== cdEnd) {
    return { valid: false, reason: "ZIP Central Directory entry count mismatch." };
  }

  for (const requiredEntry of REQUIRED_PPTX_ENTRIES) {
    if (!entrySet.has(requiredEntry)) {
      return {
        valid: false,
        reason: `Missing mandatory PPTX OOXML entry: ${requiredEntry}`,
      };
    }
  }

  return { valid: true, entries: Array.from(entrySet) };
};

/**
 * Magic-byte + structural container validation middleware.
 * Verifies extension<->MIME consistency, full PDF `%PDF-` signature, and
 * bounded zero-decompression PPTX OOXML Central Directory structure.
 */
const validateFileContent = (req, res, next) => {
  if (!req.file) {
    return next(new AppError("No file was uploaded.", 400));
  }

  const buffer = req.file.buffer;
  if (!buffer || buffer.length < 8) {
    return next(new AppError("Uploaded file is empty or too small to validate.", 400));
  }

  const ext = (req.file.originalname || "").split(".").pop().toLowerCase();
  const expectedMime = EXPECTED_DOC_MIMES[ext];
  if (!expectedMime) {
    return next(
      new AppError(
        `Unsupported file extension (.${ext}). Upload a genuine PDF or PPTX file.`,
        400
      )
    );
  }

  if (req.file.mimetype && req.file.mimetype !== expectedMime) {
    return next(
      new AppError(
        `File content and MIME type do not match its .${ext} extension.`,
        400
      )
    );
  }

  if (ext === "pdf") {
    if (buffer.subarray(0, 5).toString("ascii") === "%PDF-") {
      return next();
    }
    return next(
      new AppError(
        `File content does not match its .pdf extension. Upload a genuine PDF or PPTX file.`,
        400
      )
    );
  }

  // ext === "pptx"
  const zipCheck = validatePptxZipStructure(buffer);
  if (!zipCheck.valid) {
    return next(
      new AppError(
        `File content does not match its .pptx extension (${zipCheck.reason}). Upload a genuine PDF or PPTX file.`,
        400
      )
    );
  }

  return next();
};

const optionalValidateFileContent = (req, res, next) => {
  if (!req.file) {
    return next();
  }
  return validateFileContent(req, res, next);
};

/**
 * Image content validation middleware.
 * Verifies magic bytes for JPEG, PNG, GIF, and WebP files.
 */
const validateImageContent = (req, res, next) => {
  if (!req.file) {
    return next(new AppError("No image file was uploaded.", 400));
  }

  const buffer = req.file.buffer;
  if (!buffer || buffer.length < 12) {
    return next(new AppError("Uploaded image file is empty or corrupted.", 400));
  }

  const ext = (req.file.originalname || "").split(".").pop().toLowerCase();
  const expectedMime = EXPECTED_IMAGE_MIMES[ext];
  if (!expectedMime) {
    return next(
      new AppError(
        `Unsupported image extension (.${ext}). Upload a genuine JPEG, PNG, GIF, or WebP image.`,
        400
      )
    );
  }

  if (req.file.mimetype && req.file.mimetype !== expectedMime) {
    return next(
      new AppError(
        `File content and MIME type do not match image format (.${ext}). Upload a genuine JPEG, PNG, GIF, or WebP image.`,
        400
      )
    );
  }

  const hex4 = buffer.slice(0, 4).toString("hex").toUpperCase();
  const hex3 = buffer.slice(0, 3).toString("hex").toUpperCase();

  let isValid = false;

  // JPEG: FF D8 FF
  if (["jpg", "jpeg"].includes(ext) && hex3 === "FFD8FF") {
    isValid = true;
  }
  // PNG: 89 50 4E 47
  else if (ext === "png" && hex4 === "89504E47") {
    isValid = true;
  }
  // GIF: 47 49 46 38 (GIF8)
  else if (ext === "gif" && hex4 === "47494638") {
    isValid = true;
  }
  // WebP: RIFF (52 49 46 46) ... WEBP (57 45 42 50 at offset 8)
  else if (ext === "webp" && hex4 === "52494646") {
    const webpTag = buffer.slice(8, 12).toString("ascii");
    if (webpTag === "WEBP") {
      isValid = true;
    }
  }

  if (!isValid) {
    return next(
      new AppError(
        `File content does not match image format (.${ext}). Upload a genuine JPEG, PNG, GIF, or WebP image.`,
        400
      )
    );
  }

  next();
};

module.exports = {
  upload,
  bannerUpload,
  validateFileContent,
  optionalValidateFileContent,
  validateImageContent,
  validatePptxZipStructure,
  MAX_SUBMISSION_FILE_SIZE,
  submissionUploadPolicy,
};
