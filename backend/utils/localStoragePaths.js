const fs = require("fs");
const path = require("path");

const UPLOADS_DIRECTORY = path.resolve(__dirname, "..", "uploads");

function invalidLocalUploadPath() {
  const error = new Error("Invalid local upload path.");
  error.code = "INVALID_LOCAL_UPLOAD_PATH";
  return error;
}

function isPathInside(root, candidate, allowRoot = false) {
  const relative = path.relative(root, candidate);
  if (allowRoot && relative === "") return true;

  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/**
 * Resolve a stored /uploads/... URL to a path inside the configured upload
 * directory. Both the public URL form and its relative equivalent are accepted.
 */
function resolveLocalUploadPath(fileUrl, uploadsDirectory = UPLOADS_DIRECTORY) {
  if (typeof fileUrl !== "string" || !fileUrl.trim()) {
    throw invalidLocalUploadPath();
  }

  const value = fileUrl.trim();
  if (/^https?:\/\//i.test(value) || /[\\\0]/.test(value)) {
    throw invalidLocalUploadPath();
  }

  const pathPart = value.split(/[?#]/, 1)[0];
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathPart);
  } catch {
    throw invalidLocalUploadPath();
  }

  if (/[\\\0]/.test(decodedPath)) {
    throw invalidLocalUploadPath();
  }

  const relativePath = decodedPath.startsWith("/")
    ? decodedPath.slice(1)
    : decodedPath;
  const segments = relativePath.split("/");

  if (
    segments[0] !== "uploads" ||
    segments.length < 2 ||
    segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw invalidLocalUploadPath();
  }

  const root = path.resolve(uploadsDirectory);
  const candidate = path.resolve(root, ...segments.slice(1));
  if (!isPathInside(root, candidate)) {
    throw invalidLocalUploadPath();
  }

  return candidate;
}

/**
 * Resolve an existing local file and check its real path as well as its
 * lexical path. This prevents symlinks inside uploads from exposing files
 * outside the configured directory.
 */
async function resolveExistingLocalUploadPath(
  fileUrl,
  uploadsDirectory = UPLOADS_DIRECTORY
) {
  const root = path.resolve(uploadsDirectory);
  const candidatePath = resolveLocalUploadPath(fileUrl, root);
  const [realRoot, realPath] = await Promise.all([
    fs.promises.realpath(root),
    fs.promises.realpath(candidatePath),
  ]);

  if (!isPathInside(realRoot, realPath)) {
    throw invalidLocalUploadPath();
  }

  const stats = await fs.promises.stat(realPath);
  if (!stats.isFile()) {
    throw invalidLocalUploadPath();
  }

  return { candidatePath, realPath };
}

async function readLocalUpload(fileUrl, uploadsDirectory = UPLOADS_DIRECTORY) {
  const resolved = await resolveExistingLocalUploadPath(
    fileUrl,
    uploadsDirectory
  );
  return fs.promises.readFile(resolved.realPath);
}

module.exports = {
  UPLOADS_DIRECTORY,
  isPathInside,
  readLocalUpload,
  resolveExistingLocalUploadPath,
  resolveLocalUploadPath,
};
