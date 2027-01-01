import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";

const exec = promisify(execFile);

async function findBrowser() {
  for (const executable of [
    process.env.CHROME_BIN,
    process.env.CHROMIUM_BIN,
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].filter(Boolean)) {
    try {
      await exec(executable, ["--version"], { timeout: 10000 });
      return executable;
    } catch {
      /* Try the next installed browser. */
    }
  }
  throw new Error(
    "Scheduling integration tests require Chrome or Chromium (set CHROME_BIN)."
  );
}

test(
  "resource scheduling workspace tab works end to end",
  { timeout: 120000 },
  async (t) => {
    const browser = await findBrowser();
    const directory = await mkdtemp(join(tmpdir(), "scheduling-test-"));
    try {
      const bundle = await build({
        configFile: false,
        logLevel: "error",
        define: { "process.env.NODE_ENV": JSON.stringify("production") },
        plugins: [
          {
            name: "scheduling-test-stubs",
            enforce: "pre",
            resolveId(id) {
              if (id === "socket.io-client") return "\0scheduling-socket-stub";
              if (id === "react-hot-toast") return "\0scheduling-toast-stub";
            },
            load(id) {
              if (id === "\0scheduling-socket-stub") {
                return "export const io = () => ({ on() {}, off() {}, emit() {} });";
              }
              if (id === "\0scheduling-toast-stub") {
                return "const noop = () => {}; export const toast = Object.assign(noop, { success: noop, error: noop, custom: noop }); export default toast;";
              }
            },
          },
        ],
        build: {
          write: false,
          minify: false,
          lib: {
            entry: fileURLToPath(
              new URL("./scheduling.browser.js", import.meta.url)
            ),
            name: "SchedulingIntegration",
            formats: ["iife"],
          },
        },
      });
      const outputs = Array.isArray(bundle) ? bundle : [bundle];
      const chunks = outputs
        .flatMap((output) => output.output)
        .filter((item) => item.type === "chunk");
      assert.equal(chunks.length, 1, "expected a self-contained browser bundle");

      const html = join(directory, "index.html");
      await writeFile(join(directory, "bundle.js"), chunks[0].code);
      await writeFile(
        html,
        `<!doctype html><html><body>
          <pre id="scheduling-test-error"></pre>
          <script>window.addEventListener("error", event => {
            document.getElementById("scheduling-test-error").textContent =
              encodeURIComponent(event.message + " " + (event.error?.stack || ""));
          });</script>
          <script src="bundle.js"></script>
        </body></html>`
      );

      const { stdout, stderr } = await exec(
        browser,
        [
          "--headless",
          "--no-sandbox",
          "--disable-dev-shm-usage",
          "--disable-gpu",
          "--no-first-run",
          "--no-default-browser-check",
          "--user-data-dir=" + join(directory, "profile"),
          "--virtual-time-budget=8000",
          "--dump-dom",
          pathToFileURL(html).href,
        ],
        { timeout: 60000, maxBuffer: 16 * 1024 * 1024 }
      );

      const match = stdout.match(
        /<pre id="scheduling-test-results">([^<]+)<\/pre>/
      );
      const error = stdout.match(
        /<pre id="scheduling-test-error">([^<]*)<\/pre>/
      );
      assert.ok(
        match,
        "browser did not complete scheduling scenarios: " +
          (error?.[1] ? decodeURIComponent(error[1]) : stderr.slice(-2000))
      );
      const results = JSON.parse(decodeURIComponent(match[1]));
      assert.equal(results.length, 6, "all 6 scheduling scenarios must execute");
      for (const result of results) {
        await t.test(result.name, () =>
          assert.equal(result.passed, true, result.error)
        );
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
);
