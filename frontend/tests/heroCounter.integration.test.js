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
  throw new Error("HeroCounter integration tests require Chrome or Chromium (set CHROME_BIN).");
}

test("HeroCounter cleans up intervals and observers on unmount", { timeout: 120000 }, async (t) => {
  const browser = await findBrowser();
  const directory = await mkdtemp(join(tmpdir(), "hero-counter-test-"));
  try {
    const bundle = await build({
      configFile: false,
      logLevel: "error",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      build: {
        write: false,
        minify: false,
        lib: {
          entry: fileURLToPath(new URL("./heroCounter.browser.js", import.meta.url)),
          name: "HeroCounterIntegration",
          formats: ["iife"],
        },
      },
    });
    const outputs = Array.isArray(bundle) ? bundle : [bundle];
    const chunks = outputs.flatMap((output) => output.output).filter((item) => item.type === "chunk");
    assert.equal(chunks.length, 1, "expected a self-contained browser test bundle");

    const html = join(directory, "index.html");
    await writeFile(
      html,
      `<!doctype html><html><body>
      <pre id="hero-counter-test-error"></pre>
      <script>window.addEventListener("error", event => {
        document.getElementById("hero-counter-test-error").textContent = encodeURIComponent(event.message + " " + (event.error?.stack || ""));
      });</script>
      <script>${chunks[0].code.replace(/<\/script>/gi, "<\\/script>")}</script></body></html>`
    );

    const { stdout } = await exec(
      browser,
      [
        "--headless",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--user-data-dir=" + join(directory, "profile"),
        "--virtual-time-budget=5000",
        "--dump-dom",
        pathToFileURL(html).href,
      ],
      { timeout: 60000, maxBuffer: 16 * 1024 * 1024 }
    );

    const match = stdout.match(/<pre id="hero-counter-test-results">([^<]+)<\/pre>/);
    const error = stdout.match(/<pre id="hero-counter-test-error">([^<]*)<\/pre>/);
    assert.ok(match, `browser test did not finish (page error: ${decodeURIComponent(error?.[1] || "")})`);

    const results = JSON.parse(match[1]);
    assert.ok(results.length > 0, "expected browser test scenarios to run");
    for (const item of results) {
      await t.test(item.name, () => {
        assert.ok(item.passed, item.error);
      });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
