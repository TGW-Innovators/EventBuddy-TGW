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
  throw new Error("EventDetail guest auth integration tests require Chrome or Chromium (set CHROME_BIN).");
}

test("EventDetail guest Login to Register CTA redirects to login without posting registration", { timeout: 120000 }, async (t) => {
  const browser = await findBrowser();
  const directory = await mkdtemp(join(tmpdir(), "event-detail-guest-test-"));
  try {
    const stubModules = [
      "components/features/AnnouncementsFeed",
      "components/features/RoundManager",
      "components/features/JudgePanel",
      "components/live/DualLiveTimer",
      "components/live/LiveAnnouncementBanner",
      "components/live/TeamMonitoringDrawer",
      "components/community/CommunityChat",
    ];
    const bundle = await build({
      configFile: false,
      logLevel: "error",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      plugins: [
        {
          name: "event-detail-guest-stubs",
          enforce: "pre",
          resolveId(id) {
            if (id === "react-hot-toast") return "\0event-detail-toast-spy";
            if (id.endsWith("services/socket") || id.endsWith("services/socket.js")) return "\0event-detail-socket-stub";
            for (const mod of stubModules) {
              if (id.endsWith(mod) || id.endsWith(`${mod}.jsx`)) return `\0stub:${mod}`;
            }
          },
          load(id) {
            if (id === "\0event-detail-toast-spy") {
              return "const push = (...args) => globalThis.eventDetailGuestToasts.push(args); export const toast = Object.assign(push, { success: push, error: push, custom: push });";
            }
            if (id === "\0event-detail-socket-stub") {
              return "const sock = { on() {}, off() {}, emit() {} }; export function getSocket() { return sock; } export function updateSocketAuth() {} export function disconnectSocket() {}";
            }
            if (id.startsWith("\0stub:")) {
              return "export default function Stub() { return null; }";
            }
          },
        },
      ],
      build: {
        write: false,
        minify: false,
        lib: {
          entry: fileURLToPath(new URL("./eventDetailGuestAuth.browser.js", import.meta.url)),
          name: "EventDetailGuestAuthIntegration",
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
      <pre id="event-detail-guest-test-error"></pre>
      <script>window.addEventListener("error", event => {
        document.getElementById("event-detail-guest-test-error").textContent = encodeURIComponent(event.message + " " + (event.error?.stack || ""));
      });</script>
      <script>${chunks[0].code.replace(/<\/script>/gi, "<\\/script>")}</script></body></html>`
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
        "--virtual-time-budget=5000",
        "--dump-dom",
        pathToFileURL(html).href,
      ],
      { timeout: 60000, maxBuffer: 16 * 1024 * 1024 }
    );

    const match = stdout.match(/<pre id="event-detail-guest-test-results">([^<]+)<\/pre>/);
    const error = stdout.match(/<pre id="event-detail-guest-test-error">([^<]*)<\/pre>/);
    assert.ok(
      match,
      "browser did not complete integration scenarios: " +
        (error?.[1] ? decodeURIComponent(error[1]) : stderr.slice(-2000))
    );
    const results = JSON.parse(decodeURIComponent(match[1]));
    assert.equal(results.length, 2, "all integration scenarios must execute");
    for (const result of results) {
      await t.test(result.name, () => assert.equal(result.passed, true, result.error));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
