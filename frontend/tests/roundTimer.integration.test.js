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
  const localChrome = process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe")
    : null;
  for (const executable of [
    process.env.CHROME_BIN,
    process.env.CHROMIUM_BIN,
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    localChrome,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
  ].filter(Boolean)) {
    try {
      await exec(executable, ["--version"], { timeout: 10000 });
      return executable;
    } catch { /* Try the next installed browser. */ }
  }
  throw new Error("Round timer integration tests require Chrome or Chromium (set CHROME_BIN).");
}

test("DualLiveTimer mounted browser integration with fake timers", { timeout: 120000 }, async t => {
  const browser = await findBrowser();
  const directory = await mkdtemp(join(tmpdir(), "round-timer-test-"));
  try {
    // Use the existing Vite toolchain to compile the actual JSX component.
    // Only toast delivery is replaced; React, React DOM and browser events are real.
    const bundle = await build({
      configFile: false,
      logLevel: "error",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      plugins: [{
        name: "round-timer-toast-spy",
        enforce: "pre",
        resolveId(id) { if (id === "react-hot-toast") return "\0round-timer-toast-spy"; },
        load(id) {
          if (id === "\0round-timer-toast-spy") return "export const toast = Object.assign(message => globalThis.roundTestToasts.push(message), { success: message => globalThis.roundTestToasts.push(message) });";
        },
      }],
      build: {
        write: false,
        minify: false,
        lib: {
          entry: fileURLToPath(new URL("./roundTimer.browser.js", import.meta.url)),
          name: "RoundTimerIntegration",
          formats: ["iife"],
        },
      },
    });
    const outputs = Array.isArray(bundle) ? bundle : [bundle];
    const chunks = outputs.flatMap(output => output.output).filter(item => item.type === "chunk");
    assert.equal(chunks.length, 1, "expected a self-contained browser test bundle");
    const html = join(directory, "index.html");
    await writeFile(join(directory, "bundle.js"), chunks[0].code);
    await writeFile(html, `<!doctype html><html><body>
      <pre id="round-test-error"></pre>
      <script>window.addEventListener("error", event => {
        document.getElementById("round-test-error").textContent = encodeURIComponent(event.message + " " + (event.error?.stack || ""));
      });</script>
      <script src="bundle.js"></script></body></html>`);
    const { stdout, stderr } = await exec(browser, [
      "--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
      "--no-first-run", "--no-default-browser-check",
      "--user-data-dir=" + join(directory, "profile"),
      "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(html).href,
    ], { timeout: 60000, maxBuffer: 16 * 1024 * 1024 });
    const match = stdout.match(/<pre id="round-test-results">([^<]+)<\/pre>/);
    const error = stdout.match(/<pre id="round-test-error">([^<]*)<\/pre>/);
    assert.ok(match, "browser did not complete integration scenarios: " + (error?.[1] ? decodeURIComponent(error[1]) : stderr.slice(-2000)));
    const results = JSON.parse(decodeURIComponent(match[1]));
    assert.equal(results.length, 5, "all integration scenarios must execute");
    for (const result of results) {
      await t.test(result.name, () => assert.equal(result.passed, true, result.error));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
