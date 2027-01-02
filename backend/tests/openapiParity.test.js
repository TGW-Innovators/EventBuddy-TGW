const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const BACKEND_DIR = path.join(__dirname, "..");
const REPO_ROOT = path.join(BACKEND_DIR, "..");
const OPENAPI_PATH = path.join(REPO_ROOT, "docs", "openapi.yaml");
const SERVER_PATH = path.join(BACKEND_DIR, "server.js");

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "options", "head"]);

// Five route families tracked by issue #409 (intentionally excludes #328 scheduling).
const TARGET_ROUTE_MODULES = [
  "./routes/announcements",
  "./routes/community",
  "./routes/emailScheduler",
  "./routes/matching",
  "./routes/admin",
];

// Operations within the target families that use optional JWT auth rather than mandatory BearerAuth.
const OPTIONAL_AUTH_OPERATIONS = new Set([
  "GET /announcements/event/{eventId}",
]);

const spec = JSON.parse(fs.readFileSync(OPENAPI_PATH, "utf8"));
const serverSource = fs.readFileSync(SERVER_PATH, "utf8");

function expressPathToOpenApi(expressPath) {
  return expressPath.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

function extractMountedPrefixes(source, routeModules) {
  const mounts = new Map();
  const mountPattern = /app\.use\(\s*["'](\/api[^"']*)["']\s*,\s*require\(\s*["']([^"']+)["']\s*\)\s*\)/g;
  for (const match of source.matchAll(mountPattern)) {
    const [, fullMount, modulePath] = match;
    if (routeModules.includes(modulePath)) {
      const relativePrefix = fullMount.replace(/^\/api/, "");
      mounts.set(modulePath, relativePrefix);
    }
  }
  return mounts;
}

/**
 * Extracts literal router.<method>("<path>", ...) declarations from an Express router file.
 * Limitation: assumes static string paths and router variable name `router`; dynamically
 * generated routes or mounted sub-routers must be handled manually.
 */
function extractRouterOperations(filePath, mountPrefix) {
  const source = fs.readFileSync(filePath, "utf8");
  const routePattern = /router\.(get|post|put|patch|delete)\(\s*["']([^"']+)["']/g;
  const operations = [];

  for (const match of source.matchAll(routePattern)) {
    const method = match[1].toUpperCase();
    const rawRoutePath = match[2];
    const combined =
      rawRoutePath === "/"
        ? mountPrefix
        : `${mountPrefix.replace(/\/$/, "")}/${rawRoutePath.replace(/^\//, "")}`;
    operations.push(`${method} ${expressPathToOpenApi(combined)}`);
  }

  return operations;
}

function collectRefs(node, refs = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, refs);
  } else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") {
        refs.push(value);
      } else {
        collectRefs(value, refs);
      }
    }
  }
  return refs;
}

function resolvePointer(root, pointer) {
  assert.ok(pointer.startsWith("#/"), `Unsupported external or non-pointer $ref: ${pointer}`);
  const segments = pointer
    .slice(2)
    .split("/")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current = root;
  for (const segment of segments) {
    assert.ok(
      current && typeof current === "object" && Object.prototype.hasOwnProperty.call(current, segment),
      `Unresolved $ref "${pointer}" at segment "${segment}"`
    );
    current = current[segment];
  }
  return current;
}

function extractPathParams(openApiPath) {
  return [...openApiPath.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
}

describe("OpenAPI spec integrity and issue #409 route parity", () => {
  test("preserves OpenAPI metadata and server base URL", () => {
    assert.equal(spec.openapi, "3.0.3");
    assert.equal(spec.info?.title, "EventBuddy REST API");
    assert.equal(spec.info?.version, "1.0.0");
    assert.ok(
      Array.isArray(spec.servers) && spec.servers.some((s) => s.url === "http://localhost:5000/api"),
      "Expected server URL http://localhost:5000/api"
    );
  });

  test("resolves every internal $ref and avoids duplicate operationIds or /api prefixes", () => {
    const refs = collectRefs(spec);
    assert.ok(refs.length > 0, "Expected at least one $ref in docs/openapi.yaml");
    for (const ref of refs) {
      resolvePointer(spec, ref);
    }

    const seenOperationIds = new Map();
    for (const [specPath, pathItem] of Object.entries(spec.paths || {})) {
      assert.equal(
        specPath.startsWith("/api/") || specPath === "/api",
        false,
        `OpenAPI path "${specPath}" must be relative to the /api server URL`
      );
      for (const [method, operation] of Object.entries(pathItem || {})) {
        if (!HTTP_METHODS.has(method)) continue;
        if (operation.operationId) {
          assert.equal(
            seenOperationIds.has(operation.operationId),
            false,
            `Duplicate operationId "${operation.operationId}" on ${method.toUpperCase()} ${specPath} and ${seenOperationIds.get(operation.operationId)}`
          );
          seenOperationIds.set(operation.operationId, `${method.toUpperCase()} ${specPath}`);
        }
      }
    }
  });

  test("maintains exact method/path parity for the five #409 route families", () => {
    const mounts = extractMountedPrefixes(serverSource, TARGET_ROUTE_MODULES);
    assert.equal(
      mounts.size,
      TARGET_ROUTE_MODULES.length,
      `Expected all ${TARGET_ROUTE_MODULES.length} target routers mounted in backend/server.js`
    );

    const mountedPrefixes = [...mounts.values()];
    const expectedOps = new Set();
    for (const modulePath of TARGET_ROUTE_MODULES) {
      const prefix = mounts.get(modulePath);
      const routerFile = path.join(BACKEND_DIR, `${modulePath}.js`);
      const ops = extractRouterOperations(routerFile, prefix);
      assert.ok(ops.length > 0, `Expected routes in ${modulePath}`);
      for (const op of ops) {
        expectedOps.add(op);
      }
    }

    const documentedOps = new Set();
    for (const [specPath, pathItem] of Object.entries(spec.paths || {})) {
      const inTargetFamily = mountedPrefixes.some(
        (prefix) => specPath === prefix || specPath.startsWith(`${prefix}/`)
      );
      if (!inTargetFamily) continue;

      for (const method of Object.keys(pathItem || {})) {
        if (HTTP_METHODS.has(method)) {
          documentedOps.add(`${method.toUpperCase()} ${specPath}`);
        }
      }
    }

    const missing = [...expectedOps].filter((op) => !documentedOps.has(op)).sort();
    const extra = [...documentedOps].filter((op) => !expectedOps.has(op)).sort();

    assert.deepEqual(missing, [], `Routes missing from docs/openapi.yaml: ${missing.join(", ")}`);
    assert.deepEqual(extra, [], `Stale/undocumented-in-code operations in docs/openapi.yaml: ${extra.join(", ")}`);
  });

  test("documents tags, parameters, responses, and auth rules for every #409 operation", () => {
    const mounts = extractMountedPrefixes(serverSource, TARGET_ROUTE_MODULES);
    const mountedPrefixes = [...mounts.values()];
    const definedTags = new Set((spec.tags || []).map((t) => t.name));

    for (const [specPath, pathItem] of Object.entries(spec.paths || {})) {
      const inTargetFamily = mountedPrefixes.some(
        (prefix) => specPath === prefix || specPath.startsWith(`${prefix}/`)
      );
      if (!inTargetFamily) continue;

      const templateParams = extractPathParams(specPath);

      for (const [method, operation] of Object.entries(pathItem || {})) {
        if (!HTTP_METHODS.has(method)) continue;
        const opKey = `${method.toUpperCase()} ${specPath}`;

        assert.ok(operation.operationId, `${opKey} is missing operationId`);
        assert.ok(operation.summary, `${opKey} is missing summary`);
        assert.ok(operation.description, `${opKey} is missing description`);
        assert.ok(Array.isArray(operation.tags) && operation.tags.length > 0, `${opKey} is missing tags`);
        for (const tag of operation.tags) {
          assert.ok(definedTags.has(tag), `${opKey} references undefined tag "${tag}"`);
        }

        const params = [...(pathItem.parameters || []), ...(operation.parameters || [])];
        const declaredPathParams = new Set(
          params.filter((p) => p.in === "path" && p.required === true).map((p) => p.name)
        );
        for (const paramName of templateParams) {
          assert.ok(
            declaredPathParams.has(paramName),
            `${opKey} is missing required path parameter "${paramName}"`
          );
        }

        assert.ok(
          operation.responses && Object.keys(operation.responses).length > 0,
          `${opKey} is missing responses`
        );

        if (OPTIONAL_AUTH_OPERATIONS.has(opKey)) {
          assert.ok(
            Array.isArray(operation.security) &&
              operation.security.some((req) => Object.keys(req).length === 0) &&
              operation.security.some((req) => Array.isArray(req.BearerAuth)),
            `${opKey} should declare optional BearerAuth security ([{}, { BearerAuth: [] }])`
          );
        } else {
          assert.deepEqual(
            operation.security,
            [{ BearerAuth: [] }],
            `${opKey} should require BearerAuth security`
          );
        }
      }
    }
  });
});
