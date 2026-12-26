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
  for (const executable of [process.env.CHROME_BIN, process.env.CHROMIUM_BIN,
    "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].filter(Boolean)) {
    try {
      await exec(executable, ["--version"], { timeout: 10000 });
      return executable;
    } catch { /* Try the next installed browser. */ }
  }
  throw new Error("Profile cancel integration tests require Chrome or Chromium (set CHROME_BIN).");
}

const STUBS = {
  "components/layout/Navbar": "export default function Navbar() { return null; }",
  "context/AuthContext": `
    import { createContext } from "react";
    const user = {
      name: "Asha", email: "asha@example.com", role: "participant", isVerified: true,
      phone: "123", avatar: "https://example.com/avatar.png", bio: "Builder",
      degree: "B.Tech", course: "B.Tech", branch: "CSE", college: "Example University",
      yearOfStudy: "3rd Year", studyYear: "3rd Year", graduationYear: "2027", cgpa: "9.1",
      organizationName: "Example Org", companyName: "Example Org",
      organizationType: "Club", companyType: "Club", designation: "Lead",
      organizationWebsite: "https://example.com", companyWebsite: "https://example.com",
      skills: ["React"], domainInterests: ["AI"],
      linkedinUrl: "https://linkedin.com/in/asha", githubUrl: "https://github.com/asha",
      portfolioUrl: "https://asha.example.com", city: "Dhaka", state: "Dhaka Division",
      country: "Bangladesh", profileCompletionPercentage: 80,
    };
    export const AuthContext = createContext({
      user,
      updateProfile: () => {},
      fetchCurrentUser: () => { globalThis.profileTestRefreshes += 1; },
    });`,
  "services/api": `
    export default {
      get: async () => ({ data: { registrations: [], submissions: [], events: [] } }),
      put: async (url, payload) => {
        globalThis.profileTestPuts.push({ url, payload });
        return { data: { success: true } };
      },
    };`,
  "react-router-dom": `
    import React from "react";
    export function Link({ to, children, ...props }) {
      return React.createElement("a", { href: to, ...props }, children);
    }`,
  "react-hot-toast": `
    export const toast = Object.assign(() => {}, { success: () => {}, error: () => {} });`,
};

test("Profile edit, cancel and reopen mounted browser integration", { timeout: 120000 }, async t => {
  const browser = await findBrowser();
  const directory = await mkdtemp(join(tmpdir(), "profile-cancel-test-"));
  try {
    // Use the existing Vite toolchain to compile the actual Profile component.
    // Only auth, the API service, navigation and toast delivery are replaced;
    // React, React DOM, FileReader and browser events are real.
    const bundle = await build({
      configFile: false,
      logLevel: "error",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      plugins: [{
        name: "profile-cancel-stubs",
        enforce: "pre",
        resolveId(id) {
          const key = Object.keys(STUBS).find((suffix) => id === suffix || id.endsWith("/" + suffix));
          return key ? "\0profile-cancel-stub:" + key : null;
        },
        load(id) {
          if (id.startsWith("\0profile-cancel-stub:")) return STUBS[id.slice("\0profile-cancel-stub:".length)];
        },
      }],
      build: {
        write: false,
        minify: false,
        lib: {
          entry: fileURLToPath(new URL("./profileCancel.browser.js", import.meta.url)),
          name: "ProfileCancelIntegration",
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
      <pre id="profile-cancel-test-error"></pre>
      <script>window.addEventListener("error", event => {
        document.getElementById("profile-cancel-test-error").textContent = encodeURIComponent(event.message + " " + (event.error?.stack || ""));
      });</script>
      <script src="bundle.js"></script></body></html>`);
    const { stdout, stderr } = await exec(browser, [
      "--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
      "--no-first-run", "--no-default-browser-check",
      "--user-data-dir=" + join(directory, "profile"),
      "--virtual-time-budget=10000", "--dump-dom", pathToFileURL(html).href,
    ], { timeout: 60000, maxBuffer: 16 * 1024 * 1024 });
    const match = stdout.match(/<pre id="profile-cancel-test-results">([^<]+)<\/pre>/);
    const error = stdout.match(/<pre id="profile-cancel-test-error">([^<]*)<\/pre>/);
    assert.ok(match, "browser did not complete integration scenarios: " + (error?.[1] ? decodeURIComponent(error[1]) : stderr.slice(-2000)));
    const results = JSON.parse(decodeURIComponent(match[1]));
    assert.equal(results.length, 3, "all integration scenarios must execute");
    for (const result of results) {
      await t.test(result.name, () => assert.equal(result.passed, true, result.error));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
