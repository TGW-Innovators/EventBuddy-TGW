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
  for (const browser of [process.env.CHROME_BIN, process.env.CHROMIUM_BIN, "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].filter(Boolean)) {
    try { await exec(browser, ["--version"], { timeout: 10000 }); return browser; }
    catch { /* continue with the next installed browser */ }
  }
  throw new Error("Form analytics integration tests require Chrome or Chromium (set CHROME_BIN).");
}

test("form workspace aggregate analytics with real React/Chromium and mock HTTP responses", { timeout: 120000 }, async (t) => {
  const browser = await findBrowser();
  const directory = await mkdtemp(join(tmpdir(), "form-analytics-test-"));
  try {
    const bundle = await build({
      configFile: false, logLevel: "error", define: { "process.env.NODE_ENV": JSON.stringify("production") },
      build: { write: false, minify: false, lib: { entry: fileURLToPath(new URL("./formAnalytics.browser.js", import.meta.url)), name: "FormAnalyticsIntegration", formats: ["iife"] } },
    });
    const outputs = (Array.isArray(bundle) ? bundle : [bundle]).flatMap((output) => output.output);
    const chunks = outputs.filter((item) => item.type === "chunk");
    assert.equal(chunks.length, 1);
    await writeFile(join(directory, "bundle.js"), chunks[0].code);
    const styles = outputs.find((item) => item.type === "asset" && item.fileName.endsWith(".css"));
    if (styles) await writeFile(join(directory, "style.css"), styles.source);
    const html = join(directory, "index.html");
    await writeFile(html, '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="style.css"></head><body><script src="bundle.js"></script></body></html>');
    const { stdout, stderr } = await exec(browser, ["--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--user-data-dir=" + join(directory, "profile"), "--virtual-time-budget=15000", "--dump-dom", pathToFileURL(html).href], { timeout: 60000, maxBuffer: 12 * 1024 * 1024 });
    const result = stdout.match(/<pre id="form-analytics-test-results">([^<]+)<\/pre>/);
    const error = stdout.match(/<pre id="form-analytics-test-error">([^<]+)<\/pre>/);
    assert.ok(result, error?.[1] ? decodeURIComponent(error[1]) : stderr.slice(-2000));
    const scenarios = JSON.parse(decodeURIComponent(result[1]));
    for (const scenario of scenarios) await t.test(scenario.name, () => assert.equal(scenario.passed, true, scenario.error));
    assert.equal(scenarios.length, 4, error?.[1] && decodeURIComponent(error[1]));
    // Opt-in visual evidence from the actual component with synthetic fixtures.
    if (process.env.FORM_ANALYTICS_SCREENSHOT) {
      await exec(browser, ["--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--window-size=1440,1050", "--force-device-scale-factor=1", "--user-data-dir=" + join(directory, "preview"), "--virtual-time-budget=10000", "--screenshot=" + process.env.FORM_ANALYTICS_SCREENSHOT, pathToFileURL(html).href + "?preview=1"], { timeout: 60000 });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
