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
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean)) {
    try {
      await exec(executable, ["--version"], { timeout: 10000 });
      return executable;
    } catch {
      /* Try next candidate */
    }
  }
  throw new Error("No Chromium/Chrome/Edge browser executable found for mounted integration test.");
}

const STUBS = {
  "context/AuthContext": `
    import { createContext } from "react";
    const AuthContext = createContext({ user: null });
    export { AuthContext };
    export default AuthContext;
  `,
  "services/api": `
    export default {
      get: async (url, config) => {
        const state = globalThis.announcementTestState;
        state.gets.push(config?.params ?? null);
        return state.getImpl
          ? state.getImpl(url, config)
          : { data: { announcements: state.announcements } };
      },
      put: async (url, payload) => {
        globalThis.announcementTestState.puts.push({ url, payload });
        return globalThis.announcementTestState.putImpl(url, payload);
      },
      post: async () => ({
        data: { success: true, announcement: globalThis.announcementTestState.created },
      }),
      delete: async () => ({ data: { success: true } }),
    };
  `,
  "react-hot-toast": `
    const toast = Object.assign(() => {}, {
      success: (msg) => { globalThis.announcementTestState?.toasts.success.push(msg); },
      error: (msg) => { globalThis.announcementTestState?.toasts.error.push(msg); },
    });
    export default toast;
    export { toast };
  `,
};

test("AnnouncementsFeed edit, cancel, save and API failure and history paging mounted browser integration (#397, #382)", { timeout: 120000 }, async (t) => {
  const browser = await findBrowser();
  const directory = await mkdtemp(join(tmpdir(), "announcement-edit-test-"));
  try {
    const bundle = await build({
      configFile: false,
      logLevel: "error",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      plugins: [
        {
          name: "announcement-edit-stubs",
          enforce: "pre",
          resolveId(id) {
            const key = Object.keys(STUBS).find((suffix) => id === suffix || id.endsWith("/" + suffix));
            return key ? "\0announcement-edit-stub:" + key : null;
          },
          load(id) {
            if (id.startsWith("\0announcement-edit-stub:")) {
              return STUBS[id.slice("\0announcement-edit-stub:".length)];
            }
          },
        },
      ],
      build: {
        write: false,
        minify: false,
        lib: {
          entry: fileURLToPath(new URL("./announcementsFeedEdit.browser.js", import.meta.url)),
          name: "AnnouncementsFeedEditIntegration",
          formats: ["iife"],
        },
      },
    });
    const outputs = Array.isArray(bundle) ? bundle : [bundle];
    const chunks = outputs.flatMap((output) => output.output).filter((item) => item.type === "chunk");
    assert.equal(chunks.length, 1, "expected a self-contained browser test bundle");
    const html = join(directory, "index.html");
    await writeFile(join(directory, "bundle.js"), chunks[0].code);
    await writeFile(
      html,
      `<!doctype html><html><body>
        <pre id="announcement-edit-test-error"></pre>
        <script>window.addEventListener("error", event => {
          document.getElementById("announcement-edit-test-error").textContent = encodeURIComponent(event.message + " " + (event.error?.stack || ""));
        });</script>
        <script src="bundle.js"></script></body></html>`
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
        "--virtual-time-budget=10000",
        "--dump-dom",
        pathToFileURL(html).href,
      ],
      { timeout: 60000, maxBuffer: 16 * 1024 * 1024 }
    );
    const match = stdout.match(/<pre id="announcement-edit-test-results">([^<]+)<\/pre>/);
    const error = stdout.match(/<pre id="announcement-edit-test-error">([^<]*)<\/pre>/);
    assert.ok(
      match,
      "browser did not complete integration scenarios: " +
        (error?.[1] ? decodeURIComponent(error[1]) : stderr.slice(-2000))
    );
    const results = JSON.parse(decodeURIComponent(match[1]));
    assert.equal(results.length, 11, "all 11 integration scenarios must execute");
    for (const result of results) {
      await t.test(result.name, () => assert.equal(result.passed, true, result.error));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
