import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import Profile from "../src/pages/Profile.jsx";

// Mounted by profileCancel.integration.test.js with AuthContext, the API
// service, Navbar, router Link and toast replaced by recording stubs.
// globalThis.profileTestPuts collects every profile update request.

const results = [];

function equal(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(label + ": expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
  }
}

function waitFor(check, label) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      let value;
      try { value = check(); } catch { value = false; }
      if (value) resolve(value);
      else if (Date.now() - started > 4000) reject(new Error("timed out waiting for " + label));
      else setTimeout(poll, 10);
    };
    poll();
  });
}

function waitForMutation(check, target, label) {
  return new Promise((resolve, reject) => {
    let timeout;
    const observer = new MutationObserver(() => {
      let value;
      try { value = check(); } catch { value = false; }
      if (value) {
        observer.disconnect();
        clearTimeout(timeout);
        resolve(value);
      }
    });
    observer.observe(target, { attributes: true, childList: true, subtree: true });
    timeout = setTimeout(() => {
      observer.disconnect();
      reject(new Error("timed out waiting for " + label));
    }, 8000);
    let value;
    try { value = check(); } catch { value = false; }
    if (value) {
      observer.disconnect();
      clearTimeout(timeout);
      resolve(value);
    }
  });
}

async function scenario(name, run) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  globalThis.profileTestPuts = [];
  globalThis.profileTestRefreshes = 0;
  const helpers = {
    host,
    button: (text) => [...host.querySelectorAll("button")].find((b) => b.textContent.includes(text)),
    byPlaceholder: (part) => host.querySelector(`[placeholder*="${part}"]`),
    avatarSrc: () => host.querySelector("img")?.getAttribute("src"),
    puts: () => globalThis.profileTestPuts,
    click: (el) => flushSync(() => el.click()),
    setValue: (el, value) => {
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
      flushSync(() => el.dispatchEvent(new Event("input", { bubbles: true })));
    },
    selectAvatar: async () => {
      const input = host.querySelector('input[type="file"]');
      const file = new File(["fake-png-bytes"], "avatar.png", { type: "image/png" });
      Object.defineProperty(input, "files", { configurable: true, value: [file] });
      flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
      await waitForMutation(() => helpers.avatarSrc()?.startsWith("data:image/png"), host, "avatar preview");
    },
  };
  try {
    flushSync(() => root.render(React.createElement(Profile)));
    await waitFor(() => helpers.button("Edit Profile") && helpers.avatarSrc(), "profile to load");
    await run(helpers);
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: String(error.stack || error) });
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
}

async function main() {
await scenario("cancel discards text and URL edits and sends no update", async (h) => {
  h.click(h.button("Edit Profile"));
  h.setValue(h.byPlaceholder("Share a brief overview"), "Unsaved bio");
  h.setValue(h.byPlaceholder("Stanford University"), "Unsaved College");
  h.setValue(h.byPlaceholder("B.Tech"), "M.Tech");
  h.setValue(h.byPlaceholder("3rd Year"), "4th Year");
  h.setValue(h.byPlaceholder("github.com/username"), "https://github.com/unsaved");
  h.setValue(h.byPlaceholder("linkedin.com/in/username"), "https://linkedin.com/in/unsaved");
  h.setValue(h.byPlaceholder("yourportfolio.dev"), "https://unsaved.example.com");
  h.click(h.button("Cancel"));
  equal(h.puts(), [], "profile update requests after cancel");
  equal(h.host.textContent.includes("Unsaved bio"), false, "unsaved bio still shown");
  equal(h.host.textContent.includes("Builder"), true, "saved bio restored");

  h.click(h.button("Edit Profile"));
  equal(h.byPlaceholder("Share a brief overview").value, "Builder", "bio on reopen");
  equal(h.byPlaceholder("Stanford University").value, "Example University", "college on reopen");
  equal(h.byPlaceholder("B.Tech").value, "B.Tech", "degree on reopen");
  equal(h.byPlaceholder("3rd Year").value, "3rd Year", "year of study on reopen");
  equal(h.byPlaceholder("github.com/username").value, "https://github.com/asha", "GitHub URL on reopen");
  equal(h.byPlaceholder("linkedin.com/in/username").value, "https://linkedin.com/in/asha", "LinkedIn URL on reopen");
  equal(h.byPlaceholder("yourportfolio.dev").value, "https://asha.example.com", "portfolio URL on reopen");
  equal(h.puts(), [], "profile update requests after reopen");
});

await scenario("avatar selection only previews, cancel restores saved avatar", async (h) => {
  equal(h.avatarSrc(), "https://example.com/avatar.png", "saved avatar before edit");
  h.click(h.button("Edit Profile"));
  await h.selectAvatar();
  equal(h.puts(), [], "profile update requests after avatar selection");
  equal(globalThis.profileTestRefreshes, 0, "current-user refreshes after avatar selection");
  h.click(h.button("Cancel"));
  equal(h.avatarSrc(), "https://example.com/avatar.png", "avatar after cancel");
  equal(h.puts(), [], "profile update requests after avatar cancel");

  h.click(h.button("Edit Profile"));
  equal(h.avatarSrc(), "https://example.com/avatar.png", "avatar on reopen");
  equal(h.puts(), [], "profile update requests after avatar reopen");
});

await scenario("avatar is persisted only when the profile is saved", async (h) => {
  h.click(h.button("Edit Profile"));
  await h.selectAvatar();
  const preview = h.avatarSrc();
  equal(h.puts(), [], "profile update requests before save");
  h.click(h.button("Save Profile"));
  await waitFor(() => h.puts().length === 1, "one profile update on save");
  equal(h.puts()[0].url, "/auth/profile", "save request url");
  equal(h.puts()[0].payload.avatar, preview, "saved avatar is the selected preview");
  equal(h.puts()[0].payload.degree, "B.Tech", "saved degree");
  equal(h.puts()[0].payload.githubUrl, "https://github.com/asha", "saved GitHub URL");
});

}
main().then(() => {
const report = document.createElement("pre");
report.id = "profile-cancel-test-results";
report.textContent = encodeURIComponent(JSON.stringify(results));
document.body.appendChild(report);
});
