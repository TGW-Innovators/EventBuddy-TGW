import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import RoundManager from "../src/components/features/RoundManager.jsx";
import api from "../src/services/api.js";

const results = [];
const originalAdapter = api.defaults.adapter;

function assert(condition, message) {
  if (!condition) throw new Error(message || "Assertion failed");
}

function equal(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

function setInputValue(el, value) {
  const proto =
    el.tagName === "SELECT"
      ? HTMLSelectElement.prototype
      : el.tagName === "TEXTAREA"
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor.set.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

async function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, label, timeout = 4000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await wait(15);
  }
}

async function scenario(name, run) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  globalThis.roundManagerTestToasts = [];
  try {
    await run({ host, root });
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: String(error.stack || error) });
  } finally {
    flushSync(() => root.unmount());
    api.defaults.adapter = originalAdapter;
    host.remove();
    delete globalThis.roundManagerTestToasts;
  }
}

(async () => {
  await scenario("a late response cannot replace another event's rounds", async ({ host, root }) => {
    let finishOldRequest;
    api.defaults.adapter = async config => {
      const response = rounds => ({ config, status: 200, headers: {}, data: { success: true, rounds } });
      if (config.url === "/rounds/event/old") {
        return new Promise(resolve => {
          finishOldRequest = () => resolve(response([{ _id: "old", name: "Old finals", order: 1 }]));
        });
      }
      return response([]);
    };
    const show = eventId => root.render(React.createElement(RoundManager, { eventId, isOrganizer: true }));
    show("old");
    await waitFor(() => finishOldRequest, "first event request");
    show("new");
    await waitFor(() => host.textContent.includes("No rounds defined"), "new event response");
    finishOldRequest();
    await wait(0);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    assert(host.textContent.includes("No rounds defined"), "new event stays empty");
    assert(!host.textContent.includes("Old finals"), "old event data must stay hidden");
  });

  await scenario("round loading distinguishes errors, empty results and cached rounds", async ({ host, root }) => {
    let request = 0;
    api.defaults.adapter = async config => {
      request++;
      if (request === 1) throw new Error("offline");
      const rounds = request === 2 ? [] : [{ _id: "r1", name: "Regional finals", order: 1, status: "upcoming", roundType: "online" }];
      return { config, status: 200, headers: {}, data: { success: request !== 4, rounds } };
    };
    const click = text => [...host.querySelectorAll("button")].find(b => b.textContent.trim() === text).click();
    const failed = () => host.textContent.includes("Could not load rounds");
    root.render(React.createElement(RoundManager, { eventId: "evt-1", isOrganizer: true }));
    await waitFor(failed, "load failure");
    assert(!host.textContent.includes("No rounds defined"), "failure must not imply an empty event");
    click("Retry");
    await waitFor(() => host.textContent.includes("No rounds defined"), "successful empty response");
    assert(!failed(), "retry clears error");
    click("Refresh");
    await waitFor(() => host.textContent.includes("Regional finals"), "loaded round");
    click("Refresh");
    await waitFor(failed, "failed refresh");
    assert(host.textContent.includes("Regional finals"), "refresh preserves existing rounds");
    click("Retry");
    await waitFor(() => request === 5 && !failed(), "recovery");
  });
  await scenario(
    "creates round with auto-order, validates invalid threshold, and edits round cleanly",
    async ({ host, root }) => {
      const rounds = [
        {
          _id: "r1",
          event: "evt-1",
          name: "Round 1",
          order: 1,
          roundType: "online",
          status: "completed",
          scoringMode: "elimination",
          autoAdvanceThreshold: 70,
        },
      ];
      const posted = [];
      const putPayloads = [];

      api.defaults.adapter = async (config) => {
        if (config.method === "get" && config.url === "/rounds/event/evt-1") {
          return { config, status: 200, data: { success: true, rounds }, headers: {} };
        }
        if (config.method === "post" && config.url === "/rounds/event/evt-1") {
          const body = JSON.parse(config.data);
          posted.push(body);
          const created = { _id: "r2", event: "evt-1", order: 2, ...body };
          rounds.push(created);
          return { config, status: 201, data: { success: true, round: created }, headers: {} };
        }
        if (config.method === "put" && config.url === "/rounds/r2") {
          const body = JSON.parse(config.data);
          putPayloads.push(body);
          const updated = { ...rounds[1], ...body };
          rounds[1] = updated;
          return { config, status: 200, data: { success: true, round: updated }, headers: {} };
        }
        throw new Error(`Unexpected request: ${config.method} ${config.url}`);
      };

      flushSync(() => {
        root.render(React.createElement(RoundManager, { eventId: "evt-1", isOrganizer: true }));
      });

      await waitFor(() => host.textContent.includes("Round 1"), "initial rounds");
      assert(host.textContent.includes("Threshold >= 70%"), "displays configured threshold badge");

      // Open Add Round form
      const addBtn = [...host.querySelectorAll("button")].find((b) =>
        b.textContent.includes("Add Round")
      );
      assert(addBtn, "Add Round button rendered");
      flushSync(() => addBtn.click());

      const nameInput = host.querySelector('input[name="name"]');
      const orderInput = host.querySelector('input[name="order"]');
      const modeSelect = host.querySelector('select[name="scoringMode"]');
      const thresholdInput = host.querySelector('input[name="autoAdvanceThreshold"]');
      const statusSelect = host.querySelector('select[name="status"]');

      assert(orderInput.value === "", "new round order defaults to blank for automatic ordering");

      // Invalid threshold 105 should fail client validation without POST
      setInputValue(nameInput, "Semifinals");
      setInputValue(thresholdInput, "105");
      const form = host.querySelector("form");
      flushSync(() => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
      equal(posted.length, 0, "invalid threshold does not POST");
      assert(host.textContent.includes("finite number between 0 and 100"), "renders threshold error");

      // Fix to valid accumulative 82.5 and submit
      setInputValue(modeSelect, "accumulative");
      setInputValue(thresholdInput, "82.5");
      setInputValue(statusSelect, "active");
      flushSync(() => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

      await waitFor(() => host.textContent.includes("Semifinals"), "created round card");
      equal(posted.length, 1, "POST called once");
      equal(Object.hasOwn(posted[0], "order"), false, "blank order omitted for auto-order");
      equal(posted[0].scoringMode, "accumulative", "scoringMode sent");
      equal(posted[0].autoAdvanceThreshold, 82.5, "threshold sent");

      // Click Edit on Round 1 then immediately switch to Edit Round 2 (tests RoundForm key reset)
      const editR1 = host.querySelector('button[aria-label="Edit Round 1"]');
      const editR2 = host.querySelector('button[aria-label="Edit Semifinals"]');
      flushSync(() => editR1.click());
      equal(host.querySelector('input[name="name"]').value, "Round 1", "loads R1 into form");
      flushSync(() => editR2.click());
      equal(host.querySelector('input[name="name"]').value, "Semifinals", "key reset loads R2 into form");
      equal(host.querySelector('select[name="scoringMode"]').value, "accumulative", "key reset preserves R2 mode");

      setInputValue(host.querySelector('input[name="autoAdvanceThreshold"]'), "0");
      flushSync(() =>
        host.querySelector("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
      );
      await waitFor(() => putPayloads.length === 1, "PUT completes");
      equal(putPayloads[0].autoAdvanceThreshold, 0, "preserves 0 threshold boundary");
      await waitFor(() => host.textContent.includes("Threshold >= 0%"), "card reflects updated 0% threshold");
    }
  );

  await scenario(
    "gates upcoming rounds, blocks on 409 error with retry, shows results, and handles idempotent replay",
    async ({ host, root }) => {
      const rounds = [
        {
          _id: "r-upcoming",
          event: "evt-1",
          name: "Upcoming Finals",
          order: 2,
          roundType: "finals",
          status: "upcoming",
          scoringMode: "accumulative",
          autoAdvanceThreshold: 80,
        },
        {
          _id: "r-completed",
          event: "evt-1",
          name: "Qualifier",
          order: 1,
          roundType: "online",
          status: "completed",
          scoringMode: "elimination",
          autoAdvanceThreshold: 75,
        },
      ];

      let advanceCalls = 0;
      let releaseFirstAdvance;

      api.defaults.adapter = async (config) => {
        if (config.method === "get" && config.url === "/rounds/event/evt-1") {
          return { config, status: 200, data: { success: true, rounds }, headers: {} };
        }
        if (config.method === "post" && config.url === "/rounds/r-completed/advance") {
          advanceCalls += 1;
          if (advanceCalls === 1) {
            await new Promise((resolve) => {
              releaseFirstAdvance = resolve;
            });
            const err = new Error("Conflict");
            err.config = config;
            err.response = {
              status: 409,
              data: {
                success: false,
                message: "Cannot advance round while relevant AI screenings are queued or processing.",
                errors: [{ submissionId: "sub-queued-1", message: "AI screening is queued." }],
              },
            };
            throw err;
          }
          const isReplay = advanceCalls >= 3;
          return {
            config,
            status: 200,
            data: {
              success: true,
              advancementId: "adv-1",
              idempotentReplay: isReplay,
              scoringMode: "elimination",
              threshold: 75,
              totalSubmissions: 3,
              qualifiedCount: 1,
              eliminatedCount: 1,
              skippedCount: 0,
              preservedOverrideCount: 1,
              updatedCount: isReplay ? 0 : 2,
              decisions: [
                {
                  submissionId: "sub-1",
                  effectiveScore: 88,
                  outcome: "qualified",
                  previousStatus: "screened",
                  nextStatus: "shortlisted",
                  reason: "Round score 88 (ai) meets threshold 75.",
                },
                {
                  submissionId: "sub-2",
                  effectiveScore: 60,
                  outcome: "eliminated",
                  previousStatus: "screened",
                  nextStatus: "rejected",
                  reason: "Round score 60 (ai) is below threshold 75.",
                },
                {
                  submissionId: "sub-3",
                  effectiveScore: 40,
                  outcome: "preserved_override",
                  previousStatus: "shortlisted",
                  nextStatus: "shortlisted",
                  manualOverridePreserved: true,
                  reason: "Preserved manual organizer decision ('shortlisted').",
                },
              ],
            },
            headers: {},
          };
        }
        throw new Error(`Unexpected request: ${config.method} ${config.url}`);
      };

      flushSync(() => {
        root.render(React.createElement(RoundManager, { eventId: "evt-1", isOrganizer: true }));
      });

      await waitFor(() => host.textContent.includes("Qualifier"), "rounds loaded");

      const upcomingCard = [...host.querySelectorAll(".glass-card")].find((el) =>
        el.textContent.includes("Upcoming Finals")
      );
      const upcomingAdvanceBtn = [...upcomingCard.querySelectorAll("button")].find((b) =>
        b.textContent.includes("Advance Round")
      );
      assert(upcomingAdvanceBtn.disabled, "Advance Round disabled on upcoming round");

      const completedCard = [...host.querySelectorAll(".glass-card")].find((el) =>
        el.textContent.includes("Qualifier")
      );
      const advanceBtn = [...completedCard.querySelectorAll("button")].find((b) =>
        b.textContent.includes("Advance Round")
      );
      assert(!advanceBtn.disabled, "Advance Round enabled on completed round");

      // Opens confirmation dialog
      flushSync(() => advanceBtn.click());
      const dialog = host.querySelector('[role="dialog"]');
      assert(dialog && dialog.textContent.includes('Advance "Qualifier"?'), "confirmation dialog visible");

      // Confirm click -> in-flight disabled/loading state -> resolves with 409 alert + blocking ID
      const confirmBtn = [...dialog.querySelectorAll("button")].find((b) =>
        b.textContent.includes("Confirm")
      );
      flushSync(() => confirmBtn.click());
      await waitFor(() => typeof releaseFirstAdvance === "function", "in-flight advance started");
      assert(confirmBtn.disabled && dialog.textContent.includes("Advancing..."), "loading state active");

      releaseFirstAdvance();
      await waitFor(
        () => host.textContent.includes("Cannot advance round while relevant AI screenings"),
        "409 alert rendered"
      );
      assert(host.textContent.includes("sub-queued-1"), "blocking submission ID displayed");

      // Click Retry -> succeeds and renders results + preserved override
      const retryBtn = [...host.querySelectorAll("button")].find((b) =>
        b.textContent.trim() === "Retry"
      );
      assert(retryBtn, "Retry button rendered on error");
      flushSync(() => retryBtn.click());

      await waitFor(() => host.textContent.includes("Progression Results"), "results panel shown");
      assert(host.textContent.includes("Preserved Override"), "manual decision outcome rendered");
      assert(host.textContent.includes("Round score 88 (ai) meets threshold 75."), "decision reason rendered");

      // Trigger advance again -> idempotentReplay badge shown
      flushSync(() => advanceBtn.click());
      const confirmBtn2 = [...host.querySelectorAll('[role="dialog"] button')].find((b) =>
        b.textContent.includes("Confirm")
      );
      flushSync(() => confirmBtn2.click());
      await waitFor(() => host.textContent.includes("Idempotent Replay"), "idempotent replay badge shown");
    }
  );

  const out = document.createElement("pre");
  out.id = "round-manager-test-results";
  out.textContent = encodeURIComponent(JSON.stringify(results));
  document.body.appendChild(out);
})();
