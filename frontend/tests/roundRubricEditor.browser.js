import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import RoundRubricEditor from "../src/components/features/RoundRubricEditor.jsx";
import RoundManager from "../src/components/features/RoundManager.jsx";
import api from "../src/services/api.js";

const results = [];
const originalAdapter = api.defaults.adapter;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function equal(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, label, timeout = 4000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await wait(10);
  }
}

function setFieldValue(element, value) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor.set.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function findButtonByText(container, text) {
  return Array.from(container.querySelectorAll("button")).find((btn) =>
    btn.textContent.trim().includes(text)
  );
}

function getCriterionInput(container, index, field) {
  return container.querySelector(`input[id$="-criterion-${index}-${field}"]`);
}

function click(element) {
  assert(element, "Expected clickable element to exist");
  flushSync(() => {
    element.click();
  });
}

async function scenario(name, run) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  globalThis.roundRubricTestToasts = [];
  let mounted = true;
  try {
    await run({
      host,
      root,
      unmount: () => {
        flushSync(() => root.unmount());
        mounted = false;
      },
    });
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: String(error.stack || error) });
  } finally {
    if (mounted) flushSync(() => root.unmount());
    api.defaults.adapter = originalAdapter;
    host.remove();
    delete globalThis.roundRubricTestToasts;
  }
}

function EditorHarness({ initialRubrics = [], errors = {} }) {
  const [rubrics, setRubrics] = useState(initialRubrics);
  return React.createElement(RoundRubricEditor, {
    rubrics,
    onChange: setRubrics,
    errors,
  });
}

function makeAxiosError(status, data) {
  const error = new Error(data?.message || `HTTP ${status}`);
  error.response = { status, data };
  return error;
}

async function runAll() {
  await scenario(
    "RoundRubricEditor empty state, adding, editing, reordering, and removing criteria",
    async ({ host, root }) => {
      flushSync(() => {
        root.render(React.createElement(EditorHarness));
      });

      assert(
        host.textContent.includes("Using Event / Default Rubric"),
        "expected empty fallback badge"
      );
      assert(
        host.textContent.includes(
          "No custom round rubric is configured. Evaluations for this round will fall back to the event-level evaluation criteria or the default platform rubric."
        ),
        "expected empty fallback explanation"
      );

      click(findButtonByText(host, "Add Criterion"));
      click(findButtonByText(host, "Add Criterion"));

      assert(host.textContent.includes("Criterion 1"), "expected Criterion 1");
      assert(host.textContent.includes("Criterion 2"), "expected Criterion 2");
      assert(host.textContent.includes("Total Weight: 0%"), "expected initial 0% total");

      const move1Up = host.querySelector('button[aria-label="Move criterion 1 up"]');
      const move2Down = host.querySelector('button[aria-label="Move criterion 2 down"]');
      assert(move1Up.disabled === true, "first criterion up button should be disabled");
      assert(move2Down.disabled === true, "last criterion down button should be disabled");

      flushSync(() => {
        setFieldValue(getCriterionInput(host, 0, "name"), "Innovation");
        setFieldValue(getCriterionInput(host, 0, "weight"), "40");
        setFieldValue(getCriterionInput(host, 0, "description"), "Novelty");
        setFieldValue(getCriterionInput(host, 1, "name"), "Execution");
        setFieldValue(getCriterionInput(host, 1, "weight"), "60");
        setFieldValue(getCriterionInput(host, 1, "description"), "Code quality");
      });

      assert(host.textContent.includes("Total Weight: 100%"), "expected live 100% total");

      click(host.querySelector('button[aria-label="Move criterion 2 up"]'));
      assert(
        getCriterionInput(host, 0, "name").value === "Execution" &&
          getCriterionInput(host, 1, "name").value === "Innovation",
        "expected Move criterion 2 up to swap criteria"
      );

      click(host.querySelector('button[aria-label="Move criterion 1 down"]'));
      assert(
        getCriterionInput(host, 0, "name").value === "Innovation" &&
          getCriterionInput(host, 1, "name").value === "Execution",
        "expected Move criterion 1 down to restore order"
      );

      click(host.querySelector('button[aria-label="Remove criterion 2"]'));
      assert(
        getCriterionInput(host, 1, "name") === null,
        "expected second criterion to be removed"
      );
      assert(
        getCriterionInput(host, 0, "name").value === "Innovation",
        "expected Innovation to remain"
      );
      assert(host.textContent.includes("Total Weight: 40%"), "expected live 40% total after remove");
    }
  );

  await scenario(
    "RoundRubricEditor validation errors, aria-invalid, role=alert, and live total weight badge",
    async ({ host, root }) => {
      const requests = [];
      api.defaults.adapter = async (config) => {
        requests.push({ method: config.method, url: config.url, data: config.data });
        if (config.method === "get" && config.url === "/rounds/event/event-1") {
          return { config, status: 200, data: { success: true, rounds: [] }, headers: {} };
        }
        throw new Error(`Unexpected request: ${config.method} ${config.url}`);
      };

      flushSync(() => {
        root.render(React.createElement(RoundManager, { eventId: "event-1", isOrganizer: true }));
      });
      await waitFor(() => findButtonByText(host, "Add Round"), "Add Round button");

      click(findButtonByText(host, "Add Round"));
      flushSync(() => {
        setFieldValue(host.querySelector('input[name="name"]'), "Phase 1");
      });
      click(findButtonByText(host, "Add Criterion"));
      click(findButtonByText(host, "Add Criterion"));

      flushSync(() => {
        setFieldValue(getCriterionInput(host, 0, "name"), "   ");
        setFieldValue(getCriterionInput(host, 0, "weight"), "50");
        setFieldValue(getCriterionInput(host, 1, "name"), "Tech");
        setFieldValue(getCriterionInput(host, 1, "weight"), "-5");
      });

      click(findButtonByText(host, "Save Round"));
      await wait(20);
      equal(
        requests.filter((r) => r.method !== "get").length,
        0,
        "invalid rubrics should block POST"
      );

      assert(
        getCriterionInput(host, 0, "name").getAttribute("aria-invalid") === "true",
        "blank criterion name should set aria-invalid=true"
      );
      assert(
        getCriterionInput(host, 1, "weight").getAttribute("aria-invalid") === "true",
        "negative criterion weight should set aria-invalid=true"
      );

      const alerts = () =>
        Array.from(host.querySelectorAll('[role="alert"]')).map((el) => el.textContent.trim());
      assert(
        alerts().includes("Criterion name is required."),
        "expected blank name alert"
      );
      assert(
        alerts().includes("Weight must be between 0 and 100."),
        "expected negative weight alert"
      );
      assert(
        alerts().some((msg) => msg.includes("Total rubric weight must equal 100%")),
        "expected total weight alert"
      );

      // Case-insensitive duplicate name check while live validation is active
      flushSync(() => {
        setFieldValue(getCriterionInput(host, 0, "name"), "Tech");
        setFieldValue(getCriterionInput(host, 0, "weight"), "50");
        setFieldValue(getCriterionInput(host, 1, "name"), "  tech ");
        setFieldValue(getCriterionInput(host, 1, "weight"), "50");
      });

      assert(host.textContent.includes("Total Weight: 100%"), "expected live 100% badge");
      assert(
        getCriterionInput(host, 1, "name").getAttribute("aria-invalid") === "true",
        "duplicate criterion name should set aria-invalid=true"
      );
      assert(
        alerts().includes("Duplicate criterion name. Each criterion must be unique."),
        "expected duplicate name alert"
      );

      // Total weight out of tolerance (98%)
      flushSync(() => {
        setFieldValue(getCriterionInput(host, 1, "name"), "Impact");
        setFieldValue(getCriterionInput(host, 1, "weight"), "48");
      });
      assert(host.textContent.includes("Total Weight: 98%"), "expected live 98% badge");
      assert(
        alerts().some((msg) => msg.includes("Current total: 98%.")),
        "expected total weight boundary alert for 98%"
      );

      // Fix weight back to 50% -> alerts clear
      flushSync(() => {
        setFieldValue(getCriterionInput(host, 1, "weight"), "50");
      });
      assert(host.textContent.includes("Total Weight: 100%"), "expected live 100% badge");
      equal(alerts(), [], "alerts after fixing all errors");
    }
  );

  await scenario(
    "Creating a round with custom rubrics sends exact POST payload and renders RoundCard summary",
    async ({ host, root }) => {
      const capturedPosts = [];
      api.defaults.adapter = async (config) => {
        if (config.method === "get" && config.url === "/rounds/event/event-1") {
          return { config, status: 200, data: { success: true, rounds: [] }, headers: {} };
        }
        if (config.method === "post" && config.url === "/rounds/event/event-1") {
          const body = typeof config.data === "string" ? JSON.parse(config.data) : config.data;
          capturedPosts.push({ url: config.url, body });
          return {
            config,
            status: 201,
            data: {
              success: true,
              round: {
                _id: "round-101",
                ...body,
                rubrics: body.rubrics.map((item, idx) => ({ _id: `crit-${idx}`, ...item })),
              },
            },
            headers: {},
          };
        }
        throw new Error(`Unexpected request: ${config.method} ${config.url}`);
      };

      flushSync(() => {
        root.render(React.createElement(RoundManager, { eventId: "event-1", isOrganizer: true }));
      });
      await waitFor(() => findButtonByText(host, "Add Round"), "Add Round button");

      click(findButtonByText(host, "Add Round"));
      flushSync(() => {
        setFieldValue(host.querySelector('input[name="name"]'), "Design Pitch");
        setFieldValue(host.querySelector('input[name="order"]'), "1");
      });
      click(findButtonByText(host, "Add Criterion"));
      click(findButtonByText(host, "Add Criterion"));

      flushSync(() => {
        setFieldValue(getCriterionInput(host, 0, "name"), "  Clarity  ");
        setFieldValue(getCriterionInput(host, 0, "weight"), "35");
        setFieldValue(
          getCriterionInput(host, 0, "description"),
          "  Clear problem statement  "
        );
        setFieldValue(getCriterionInput(host, 1, "name"), "Architecture");
        setFieldValue(getCriterionInput(host, 1, "weight"), "65");
        setFieldValue(getCriterionInput(host, 1, "description"), "Scalable design");
      });

      click(findButtonByText(host, "Save Round"));
      await waitFor(() => host.textContent.includes("Design Pitch"), "RoundCard render");

      equal(capturedPosts.length, 1, "POST count");
      equal(capturedPosts[0].url, "/rounds/event/event-1", "POST url");
      equal(
        capturedPosts[0].body.rubrics,
        [
          { name: "Clarity", description: "Clear problem statement", weight: 35 },
          { name: "Architecture", description: "Scalable design", weight: 65 },
        ],
        "POST rubrics payload"
      );

      assert(host.textContent.includes("Custom Rubric (2 criteria)"), "expected rubric count summary");
      assert(host.textContent.includes("100% total"), "expected rubric total weight summary");
      assert(host.textContent.includes("Clarity35%"), "expected Clarity chip");
      assert(host.textContent.includes("Architecture65%"), "expected Architecture chip");
    }
  );

  await scenario(
    "Editing an existing round loads rubrics, reorders/updates, maps server 400 errors, and sends PUT payload",
    async ({ host, root }) => {
      const capturedPuts = [];
      const initialRound = {
        _id: "round-201",
        name: "Finals",
        description: "Final evaluation",
        roundType: "finals",
        order: 2,
        status: "upcoming",
        rubrics: [
          { _id: "c1", name: "Code", description: "Clean code", weight: 60 },
          { _id: "c2", name: "Demo", description: "Live demo", weight: 40 },
        ],
      };

      api.defaults.adapter = async (config) => {
        if (config.method === "get" && config.url === "/rounds/event/event-1") {
          return {
            config,
            status: 200,
            data: { success: true, rounds: [initialRound] },
            headers: {},
          };
        }
        if (config.method === "put" && config.url === "/rounds/round-201") {
          const body = typeof config.data === "string" ? JSON.parse(config.data) : config.data;
          capturedPuts.push(body);
          if (capturedPuts.length === 1) {
            throw makeAxiosError(400, {
              success: false,
              message: "Validation failed",
              errors: [
                { field: "rubrics[0].name", message: "Server rejected criterion name" },
              ],
            });
          }
          return {
            config,
            status: 200,
            data: {
              success: true,
              round: {
                ...initialRound,
                ...body,
                rubrics: body.rubrics.map((item, idx) => ({ _id: `updated-${idx}`, ...item })),
              },
            },
            headers: {},
          };
        }
        throw new Error(`Unexpected request: ${config.method} ${config.url}`);
      };

      flushSync(() => {
        root.render(React.createElement(RoundManager, { eventId: "event-1", isOrganizer: true }));
      });
      await waitFor(() => host.querySelector('button[title="Edit round"]'), "Edit round button");

      click(host.querySelector('button[title="Edit round"]'));
      assert(getCriterionInput(host, 0, "name").value === "Code", "loaded criterion 1 name");
      assert(getCriterionInput(host, 0, "weight").value === "60", "loaded criterion 1 weight");
      assert(getCriterionInput(host, 1, "name").value === "Demo", "loaded criterion 2 name");
      assert(getCriterionInput(host, 1, "weight").value === "40", "loaded criterion 2 weight");
      assert(host.textContent.includes("Total Weight: 100%"), "loaded total weight");

      click(host.querySelector('button[aria-label="Move criterion 2 up"]'));
      flushSync(() => {
        setFieldValue(getCriterionInput(host, 0, "weight"), "45");
        setFieldValue(getCriterionInput(host, 1, "weight"), "55");
      });

      // First save triggers server 400 error mapped into inline alert
      click(findButtonByText(host, "Save Round"));
      await waitFor(
        () =>
          Array.from(host.querySelectorAll('[role="alert"]')).some((el) =>
            el.textContent.includes("Server rejected criterion name")
          ),
        "server 400 inline alert"
      );
      assert(
        getCriterionInput(host, 0, "name").getAttribute("aria-invalid") === "true",
        "server error should mark criterion 1 name aria-invalid=true"
      );

      // Update criterion 1 name and save again -> succeeds
      flushSync(() => {
        setFieldValue(getCriterionInput(host, 0, "name"), "Live Demo");
      });
      click(findButtonByText(host, "Save Round"));
      await waitFor(() => host.textContent.includes("Live Demo45%"), "updated RoundCard");

      equal(capturedPuts.length, 2, "PUT count");
      equal(
        capturedPuts[1].rubrics,
        [
          { name: "Live Demo", description: "Live demo", weight: 45 },
          { name: "Code", description: "Clean code", weight: 55 },
        ],
        "PUT rubrics payload"
      );
      assert(host.textContent.includes("Code55%"), "expected updated Code chip");
    }
  );

  await scenario(
    "Clearing custom rubrics transitions back to fallback explanation and sends rubrics: [] on save",
    async ({ host, root }) => {
      const capturedPuts = [];
      const initialRound = {
        _id: "round-301",
        name: "Pitch Round",
        description: "Demo pitch",
        roundType: "offline",
        order: 1,
        status: "upcoming",
        rubrics: [{ _id: "c1", name: "Pitch", description: "Delivery", weight: 100 }],
      };

      api.defaults.adapter = async (config) => {
        if (config.method === "get" && config.url === "/rounds/event/event-1") {
          return {
            config,
            status: 200,
            data: { success: true, rounds: [initialRound] },
            headers: {},
          };
        }
        if (config.method === "put" && config.url === "/rounds/round-301") {
          const body = typeof config.data === "string" ? JSON.parse(config.data) : config.data;
          capturedPuts.push(body);
          return {
            config,
            status: 200,
            data: { success: true, round: { ...initialRound, ...body } },
            headers: {},
          };
        }
        throw new Error(`Unexpected request: ${config.method} ${config.url}`);
      };

      flushSync(() => {
        root.render(React.createElement(RoundManager, { eventId: "event-1", isOrganizer: true }));
      });
      await waitFor(() => host.querySelector('button[title="Edit round"]'), "Edit round button");

      click(host.querySelector('button[title="Edit round"]'));
      click(findButtonByText(host, "Clear Custom Rubric"));

      assert(
        host.textContent.includes("Using Event / Default Rubric"),
        "expected fallback badge after clearing"
      );
      assert(
        host.textContent.includes("No custom round rubric is configured."),
        "expected fallback explanation after clearing"
      );

      click(findButtonByText(host, "Save Round"));
      await waitFor(
        () => host.textContent.includes("Rubric: Event / Default Fallback"),
        "RoundCard fallback badge"
      );

      equal(capturedPuts.length, 1, "PUT count after clear");
      equal(capturedPuts[0].rubrics, [], "PUT rubrics payload after clear");
    }
  );

  await scenario(
    "Creating and editing a round without custom rubrics sends rubrics: [] and renders accurately",
    async ({ host, root }) => {
      const capturedPosts = [];
      const capturedPuts = [];

      api.defaults.adapter = async (config) => {
        if (config.method === "get" && config.url === "/rounds/event/event-1") {
          return { config, status: 200, data: { success: true, rounds: [] }, headers: {} };
        }
        if (config.method === "post" && config.url === "/rounds/event/event-1") {
          const body = typeof config.data === "string" ? JSON.parse(config.data) : config.data;
          capturedPosts.push(body);
          return {
            config,
            status: 201,
            data: {
              success: true,
              round: { _id: "round-401", ...body, rubrics: [] },
            },
            headers: {},
          };
        }
        if (config.method === "put" && config.url === "/rounds/round-401") {
          const body = typeof config.data === "string" ? JSON.parse(config.data) : config.data;
          capturedPuts.push(body);
          return {
            config,
            status: 200,
            data: {
              success: true,
              round: { _id: "round-401", ...body, rubrics: [] },
            },
            headers: {},
          };
        }
        throw new Error(`Unexpected request: ${config.method} ${config.url}`);
      };

      flushSync(() => {
        root.render(React.createElement(RoundManager, { eventId: "event-1", isOrganizer: true }));
      });
      await waitFor(() => findButtonByText(host, "Add Round"), "Add Round button");

      click(findButtonByText(host, "Add Round"));
      flushSync(() => {
        setFieldValue(host.querySelector('input[name="name"]'), "Qualifier");
        setFieldValue(host.querySelector('textarea[name="description"]'), "First screening");
      });
      click(findButtonByText(host, "Save Round"));

      await waitFor(() => host.textContent.includes("Qualifier"), "created Qualifier card");
      equal(capturedPosts.length, 1, "POST count");
      equal(capturedPosts[0].name, "Qualifier", "POST name");
      equal(capturedPosts[0].description, "First screening", "POST description");
      equal(capturedPosts[0].rubrics, [], "POST empty rubrics");
      assert(
        host.textContent.includes("Rubric: Event / Default Fallback"),
        "expected fallback badge on created round"
      );

      click(host.querySelector('button[title="Edit round"]'));
      flushSync(() => {
        setFieldValue(host.querySelector('input[name="name"]'), "Qualifier Updated");
      });
      click(findButtonByText(host, "Save Round"));

      await waitFor(
        () => host.textContent.includes("Qualifier Updated"),
        "updated Qualifier card"
      );
      equal(capturedPuts.length, 1, "PUT count");
      equal(capturedPuts[0].name, "Qualifier Updated", "PUT name");
      equal(capturedPuts[0].rubrics, [], "PUT empty rubrics");
      assert(
        host.textContent.includes("Rubric: Event / Default Fallback"),
        "expected fallback badge on updated round"
      );
    }
  );

  const report = document.createElement("pre");
  report.id = "round-rubric-test-results";
  report.textContent = encodeURIComponent(JSON.stringify(results));
  document.body.appendChild(report);
}

runAll().catch((error) => {
  const report = document.createElement("pre");
  report.id = "round-rubric-test-results";
  report.textContent = encodeURIComponent(
    JSON.stringify([{ name: "runner", passed: false, error: String(error.stack || error) }])
  );
  document.body.appendChild(report);
});
