import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

// Wait for the mounted page to report completion over loopback using real time.
// Chromium virtual time can advance an 8-second JS timer before a real FileReader
// has delivered its load event, particularly while other browser suites run.
async function runProfileBrowser(browser, directory, bundle) {
  const html = `<!doctype html><html><body>
    <script>
      let sent = false;
      function report(payload) {
        if (sent) return;
        sent = true;
        fetch("/results", { method: "POST", body: JSON.stringify(payload) });
      }
      window.addEventListener("error", event => report({ error: event.message + " " + (event.error?.stack || "") }));
      window.addEventListener("unhandledrejection", event => report({ error: String(event.reason) }));
      new MutationObserver(() => {
        const results = document.getElementById("profile-cancel-test-results");
        if (results) report({ results: JSON.parse(decodeURIComponent(results.textContent)) });
      }).observe(document.body, { childList: true, subtree: true });
    </script>
    <script src="/bundle.js"></script></body></html>`;
  const server = createServer();
  let child, closed, timeout;
  let stderr = "";
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    return await new Promise((resolve, reject) => {
      server.on("request", async (req, res) => {
        try {
          if (req.method === "GET" && req.url === "/") {
            // The stub's saved avatar is an external URL. Check the src value
            // without making an unrelated network request to that host.
            res.writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; style-src 'self' 'unsafe-inline'",
            }).end(html);
          } else if (req.method === "GET" && req.url === "/bundle.js") {
            res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" }).end(bundle);
          } else if (req.method === "POST" && req.url === "/results") {
            let body = "";
            req.setEncoding("utf8");
            for await (const chunk of req) {
              body += chunk;
              if (body.length > 128 * 1024) throw new Error("browser report exceeds size limit");
            }
            const report = JSON.parse(body);
            res.writeHead(200).end();
            if (report.error) reject(new Error(report.error));
            else resolve(report.results);
          } else {
            res.writeHead(404).end();
          }
        } catch (error) {
          res.writeHead(400).end();
          reject(error);
        }
      });
      timeout = setTimeout(() => reject(new Error("browser did not complete integration scenarios: " + stderr)), 60000);
      const url = `http://127.0.0.1:${server.address().port}/`;
      child = spawn(browser, [
        "--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
        "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
        "--user-data-dir=" + join(directory, "profile"),
        "--remote-debugging-port=0", url,
      ], { stdio: ["ignore", "ignore", "pipe"] });
      closed = new Promise(resolveClose => child.once("close", resolveClose));
      child.stderr.on("data", data => { stderr = (stderr + data).slice(-4000); });
      child.once("error", reject);
      child.once("exit", code => reject(new Error("browser exited before reporting results (" + code + "): " + stderr)));
    });
  } finally {
    clearTimeout(timeout);
    if (child) {
      child.kill();
      const killTimer = setTimeout(() => child.kill("SIGKILL"), 2000);
      await closed;
      clearTimeout(killTimer);
    }
    if (server.listening) {
      await new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
    }
  }
}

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
    const results = await runProfileBrowser(browser, directory, chunks[0].code);
    assert.ok(Array.isArray(results), "browser must return integration results");
    assert.equal(results.length, 3, "all integration scenarios must execute");
    for (const result of results) {
      await t.test(result.name, () => assert.equal(result.passed, true, result.error));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
