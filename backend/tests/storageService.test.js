const { afterEach, beforeEach, describe, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  CloudinaryStorageService,
  LocalStorageService,
  createStorageService,
} = require("../utils/storageService");
const {
  readLocalUpload,
  resolveLocalUploadPath,
} = require("../utils/localStoragePaths");

let uploadDirectory;

beforeEach(async () => {
  uploadDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "eventbuddy-local-storage-")
  );
});

afterEach(async () => {
  await fs.rm(uploadDirectory, { recursive: true, force: true });
});

describe("Local file storage adapter", () => {
  test("uploads a buffer under uploads and returns a screening-compatible path", async () => {
    const storage = new LocalStorageService(uploadDirectory);
    const contents = Buffer.from("%PDF-1.7 local test deliverable");

    const fileUrl = await storage.upload(
      { buffer: contents, originalname: "../../proposal.PDF", mimetype: "application/pdf" },
      "submissions"
    );

    assert.match(fileUrl, /^\/uploads\/submissions\/[0-9a-f-]+\.pdf$/i);
    assert.deepEqual(await readLocalUpload(fileUrl, uploadDirectory), contents);

    const storedPath = resolveLocalUploadPath(fileUrl, uploadDirectory);
    assert.ok((await fs.stat(storedPath)).isFile());
  });

  test("rejects missing, empty, and unsafe upload inputs", async () => {
    const storage = new LocalStorageService(uploadDirectory);
    await assert.rejects(
      storage.upload({ originalname: "empty.pdf" }, "submissions"),
      /non-empty file buffer/i
    );
    await assert.rejects(
      storage.upload({ buffer: Buffer.alloc(0) }, "submissions"),
      /non-empty file buffer/i
    );

    const file = { buffer: Buffer.from("data"), originalname: "file.pdf", mimetype: "application/pdf" };
    for (const folder of [
      "../outside",
      "/tmp",
      "submissions/../../outside",
      "submissions\\..\\outside",
      "submissions//nested",
    ]) {
      await assert.rejects(
        storage.upload(file, folder),
        /unsafe local upload subfolder/i
      );
    }
  });

  test("delete removes only the requested uploaded file", async () => {
    const storage = new LocalStorageService(uploadDirectory);
    const firstContents = Buffer.from("first file");
    const secondContents = Buffer.from("second file");

    const firstUrl = await storage.upload(
      { buffer: firstContents, originalname: "first.pdf", mimetype: "application/pdf" },
      "submissions"
    );
    const secondUrl = await storage.upload(
      { buffer: secondContents, originalname: "second.pdf", mimetype: "application/pdf" },
      "submissions"
    );

    assert.equal(await storage.delete(firstUrl), true);
    assert.equal(await storage.delete(firstUrl), false);
    await assert.rejects(readLocalUpload(firstUrl, uploadDirectory), {
      code: "ENOENT",
    });
    assert.deepEqual(
      await readLocalUpload(secondUrl, uploadDirectory),
      secondContents
    );
  });

  test("rejects traversal and non-local paths for reads and deletes", async () => {
    const storage = new LocalStorageService(uploadDirectory);
    const outsideFile = path.join(path.dirname(uploadDirectory), "outside.txt");
    await fs.writeFile(outsideFile, "do not remove");

    try {
      for (const unsafePath of [
        "/uploads/../outside.txt",
        "/uploads/%2e%2e/outside.txt",
        "uploads/%2E%2E/outside.txt",
        path.resolve(uploadDirectory, "submissions", "outside.txt"),
        "https://example.com/file.pdf",
      ]) {
        assert.throws(
          () => resolveLocalUploadPath(unsafePath, uploadDirectory),
          /invalid local upload path/i
        );
        assert.equal(await storage.delete(unsafePath), false);
      }

      assert.equal(await fs.readFile(outsideFile, "utf8"), "do not remove");
    } finally {
      await fs.rm(outsideFile, { force: true });
    }
  });

  test("local storage requires an explicit development or test environment", () => {
    assert.ok(
      createStorageService(
        { NODE_ENV: "development", STORAGE_PROVIDER: "local" },
        { uploadDirectory }
      ) instanceof LocalStorageService
    );
    assert.ok(
      createStorageService(
        { NODE_ENV: "test", STORAGE_PROVIDER: "local" },
        { uploadDirectory }
      ) instanceof LocalStorageService
    );

    assert.throws(
      () => createStorageService({ STORAGE_PROVIDER: "local" }),
      /NODE_ENV is explicitly set/i
    );
    assert.throws(
      () =>
        createStorageService({
          NODE_ENV: "production",
          STORAGE_PROVIDER: "local",
        }),
      /only permitted/i
    );
    assert.throws(
      () =>
        createStorageService({
          NODE_ENV: "staging",
          STORAGE_PROVIDER: "local",
        }),
      /only permitted/i
    );
  });

  test("production requires configured Cloudinary and never falls back to local", () => {
    assert.throws(
      () =>
        createStorageService({
          NODE_ENV: "production",
          STORAGE_PROVIDER: "cloudinary",
        }),
      /Cloudinary is required in production/i
    );

    const storage = createStorageService({
      NODE_ENV: "production",
      STORAGE_PROVIDER: "cloudinary",
      CLOUDINARY_CLOUD_NAME: "test-cloud",
      CLOUDINARY_API_KEY: "test-key",
      CLOUDINARY_API_SECRET: "test-secret",
    });
    assert.ok(storage instanceof CloudinaryStorageService);

    assert.throws(
      () =>
        createStorageService({
          NODE_ENV: "development",
          STORAGE_PROVIDER: "unknown",
        }),
      /unsupported STORAGE_PROVIDER/i
    );
  });
});
