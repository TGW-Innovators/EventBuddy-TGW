const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const cloudinary = require("cloudinary").v2;
const {
  UPLOADS_DIRECTORY,
  isPathInside,
  resolveExistingLocalUploadPath,
} = require("./localStoragePaths");

/**
 * Abstract storage interface.
 * Swap implementations without making route code depend on a provider.
 */
class StorageInterface {
  async upload(file, subfolder) {
    throw new Error("Method 'upload()' must be implemented.");
  }

  async delete(fileUrl) {
    throw new Error("Method 'delete()' must be implemented.");
  }
}

class CloudinaryStorageService extends StorageInterface {
  /**
   * Uploads a multer buffer file to Cloudinary.
   * @param {Object} file - Multer file object containing buffer
   * @param {String} subfolder - Directory/folder structure path on Cloudinary
   * @returns {String} Secure URL of the uploaded asset
   */
  async upload(file, subfolder = "eventbuddy") {
    if (!file || !Buffer.isBuffer(file.buffer)) {
      throw new Error("No file buffer provided for upload.");
    }

    return new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder: subfolder,
          resource_type: "auto",
        },
        (error, result) => {
          if (error) {
            console.error("Cloudinary upload error:", error);
            return reject(error);
          }
          resolve(result.secure_url);
        }
      );
      uploadStream.end(file.buffer);
    });
  }

  /**
   * Deletes an uploaded asset from Cloudinary using its secure URL.
   * @param {String} fileUrl - Full secure URL of the asset
   * @returns {Boolean} Success indicator of the deletion request
   */
  async delete(fileUrl) {
    if (!fileUrl) return false;

    try {
      const parts = fileUrl.split("/");
      const uploadIndex = parts.indexOf("upload");
      if (uploadIndex === -1) {
        return false;
      }

      const publicIdWithExt = parts.slice(uploadIndex + 2).join("/");
      const lastDotIndex = publicIdWithExt.lastIndexOf(".");
      const publicId =
        lastDotIndex !== -1
          ? publicIdWithExt.substring(0, lastDotIndex)
          : publicIdWithExt;

      const result = await cloudinary.uploader.destroy(publicId);
      // Cloudinary's "not found" response is idempotent success: a prior
      // retry may already have removed this asset.
      if (result.result === "ok" || result.result === "not found") return true;
      throw new Error(`Cloudinary deletion was not confirmed: ${result.result || "unknown result"}`);
    } catch (err) {
      console.error("Cloudinary asset deletion failed:", err);
      throw err;
    }
  }
}

function normalizeSubfolder(subfolder) {
  if (subfolder === undefined || subfolder === null || subfolder === "") {
    return [];
  }

  if (
    typeof subfolder !== "string" ||
    subfolder.includes("\\") ||
    subfolder.includes("\0") ||
    subfolder.startsWith("/")
  ) {
    throw new Error("Unsafe local upload subfolder.");
  }

  const segments = subfolder.split("/");
  if (
    segments.some(
      (segment) => !segment || segment === "." || segment === ".." ||
        !/^[a-zA-Z0-9_-]+$/.test(segment)
    )
  ) {
    throw new Error("Unsafe local upload subfolder.");
  }

  return segments;
}

// Only fixed extensions from an allowlist are ever appended to disk paths.
// Never derive a filesystem path component from the client-supplied filename.
const SAFE_UPLOAD_EXTENSIONS = Object.freeze({
  "application/pdf": ".pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
});

function safeFileExtension(mimetype) {
  return SAFE_UPLOAD_EXTENSIONS[mimetype] || "";
}

class LocalStorageService extends StorageInterface {
  constructor(uploadDirectory = UPLOADS_DIRECTORY) {
    super();
    this.uploadDirectory = path.resolve(uploadDirectory);
  }

  /**
   * Store a Multer buffer below the uploads directory and return the public
   * path consumed by Express static hosting and the screening queue.
   */
  async upload(file, subfolder = "eventbuddy") {
    if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
      throw new Error("A non-empty file buffer is required for local upload.");
    }

    const subfolderSegments = normalizeSubfolder(subfolder);
    const root = this.uploadDirectory;
    const destinationDirectory = path.resolve(root, ...subfolderSegments);

    if (!isPathInside(root, destinationDirectory, true)) {
      throw new Error("Local upload destination is outside the uploads directory.");
    }

    await fs.promises.mkdir(destinationDirectory, {
      recursive: true,
      mode: 0o700,
    });

    const [realRoot, realDirectory] = await Promise.all([
      fs.promises.realpath(root),
      fs.promises.realpath(destinationDirectory),
    ]);

    if (!isPathInside(realRoot, realDirectory, true)) {
      throw new Error("Local upload destination is outside the uploads directory.");
    }

    const filename = `${crypto.randomUUID()}${safeFileExtension(file.mimetype)}`;
    const destinationPath = path.join(realDirectory, filename);

    await fs.promises.writeFile(destinationPath, file.buffer, {
      flag: "wx",
      mode: 0o600,
    });

    return `/uploads/${[...subfolderSegments, filename].join("/")}`;
  }

  /**
   * Deletes only a regular file represented by a validated /uploads/... path.
   * Remote URLs and paths outside the configured directory are never removed.
   */
  async delete(fileUrl) {
    if (typeof fileUrl !== "string" || !fileUrl) return false;

    try {
      const resolved = await resolveExistingLocalUploadPath(
        fileUrl,
        this.uploadDirectory
      );
      await fs.promises.unlink(resolved.candidatePath);
      return true;
    } catch (error) {
      if (
        error.code === "ENOENT" ||
        error.code === "INVALID_LOCAL_UPLOAD_PATH"
      ) {
        return false;
      }
      throw error;
    }
  }
}

/**
 * Cloudinary remains the default and the only supported production provider.
 * Local storage must be opted into explicitly and is restricted to development
 * and test environments; it is never used as a credentials-missing fallback.
 */
function createStorageService(env = process.env, options = {}) {
  const nodeEnv = String(env.NODE_ENV || "").trim().toLowerCase();
  const provider = String(env.STORAGE_PROVIDER || "cloudinary")
    .trim()
    .toLowerCase();

  if (provider === "local") {
    if (!["development", "test"].includes(nodeEnv)) {
      throw new Error(
        "Local file storage is only permitted when NODE_ENV is explicitly set to 'development' or 'test'."
      );
    }

    return new LocalStorageService(options.uploadDirectory || UPLOADS_DIRECTORY);
  }

  if (provider !== "cloudinary") {
    throw new Error(
      `Unsupported STORAGE_PROVIDER "${provider}". Use "cloudinary" or "local".`
    );
  }

  if (nodeEnv === "production") {
    const requiredCredentials = [
      "CLOUDINARY_CLOUD_NAME",
      "CLOUDINARY_API_KEY",
      "CLOUDINARY_API_SECRET",
    ];
    const missing = requiredCredentials.filter((key) => !env[key]);
    if (missing.length > 0) {
      throw new Error(
        `Cloudinary is required in production; missing: ${missing.join(", ")}.`
      );
    }
  }

  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
  });

  return new CloudinaryStorageService();
}

const storageService = createStorageService();

module.exports = storageService;
module.exports.StorageInterface = StorageInterface;
module.exports.CloudinaryStorageService = CloudinaryStorageService;
module.exports.LocalStorageService = LocalStorageService;
module.exports.createStorageService = createStorageService;
module.exports.normalizeSubfolder = normalizeSubfolder;
