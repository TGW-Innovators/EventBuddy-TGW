const { test, describe, after } = require("node:test");
const assert = require("node:assert/strict");
const Event = require("../models/Event");
const openRouterClient = require("../utils/openRouterClient");
const formsRouter = require("../routes/forms");
const { formDefinition } = require("../utils/formDefinition");
const {
  MAX_FIELDS,
  INVALID_AI_FORM_MESSAGE,
  parseAiJson,
  validateAiFormStructure,
} = require("../utils/aiFormValidation");

const validStructure = () => ({
  title: "Hackathon Registration",
  description: "Tell us about you.",
  fields: [
    { label: "Full Name", type: "text", required: true, placeholder: "Jane Doe", options: [] },
    { label: "Email", type: "email", required: true, placeholder: "", options: [] },
    { label: "T-Shirt Size", type: "dropdown", required: false, placeholder: "", options: ["S", "M", "L"] },
  ],
});

const validate = (structure) => validateAiFormStructure(JSON.stringify(structure));

describe("AI form structure validation (#192)", () => {
  test("accepts a valid structure and returns it unchanged", () => {
    const result = validate(validStructure());

    assert.equal(result.success, true);
    assert.deepEqual(result.data, validStructure());
    assert.equal(formDefinition.safeParse(result.data).success, true);
  });

  test("accepts every supported field type", () => {
    const fields = ["text", "email", "textarea", "dropdown", "checkbox", "radio"].map((type) => ({
      label: `Field ${type}`,
      type,
      options: ["text", "email", "textarea"].includes(type) ? [] : ["Yes", "No"],
    }));

    assert.equal(validate({ title: "All types", fields }).success, true);
  });

  test("normalizes safe differences: whitespace, defaults, stray options, duplicate choices, extra keys", () => {
    const result = validate({
      title: "  Feedback  ",
      fields: [
        { label: " Comments ", type: "textarea", options: ["should be dropped"], extra: "ignored" },
        { label: "Rating", type: "radio", required: true, options: ["Good", " Good ", "Bad"] },
      ],
      unexpected: { $where: "1" },
    });

    assert.equal(result.success, true);
    assert.deepEqual(result.data, {
      title: "Feedback",
      description: "",
      fields: [
        { label: "Comments", type: "textarea", required: false, placeholder: "", options: [] },
        { label: "Rating", type: "radio", required: true, placeholder: "", options: ["Good", "Bad"] },
      ],
    });
  });

  test("rejects invalid field types", () => {
    const structure = validStructure();
    structure.fields[0].type = "phone";
    assert.equal(validate(structure).success, false);
  });

  test("rejects missing or blank labels", () => {
    for (const label of [undefined, "", "   ", 42]) {
      const structure = validStructure();
      structure.fields[0].label = label;
      assert.equal(validate(structure).success, false, `label ${JSON.stringify(label)}`);
    }
  });

  test("rejects duplicate and reserved labels", () => {
    const duplicate = validStructure();
    duplicate.fields[1].label = " Full Name ";
    assert.equal(validate(duplicate).success, false);

    const reserved = validStructure();
    reserved.fields[0].label = "constructor";
    assert.equal(validate(reserved).success, false);
  });

  test("rejects choice fields without options or with malformed options", () => {
    for (const options of [[], undefined, ["", "  "], "S,M,L", [1, 2]]) {
      const structure = validStructure();
      structure.fields[2].options = options;
      assert.equal(validate(structure).success, false, `options ${JSON.stringify(options)}`);
    }
  });

  test("rejects non-boolean required flags", () => {
    const structure = validStructure();
    structure.fields[0].required = "true";
    assert.equal(validate(structure).success, false);
  });

  test("rejects a missing title and non-array, empty or oversized fields", () => {
    const noTitle = validStructure();
    delete noTitle.title;
    assert.equal(validate(noTitle).success, false);

    for (const fields of [undefined, null, {}, "Name, Email", []]) {
      assert.equal(validate({ ...validStructure(), fields }).success, false, `fields ${JSON.stringify(fields)}`);
    }

    const tooMany = Array.from({ length: MAX_FIELDS + 1 }, (_, i) => ({ label: `Q${i}`, type: "text" }));
    assert.equal(validate({ title: "Big", fields: tooMany }).success, false);
  });

  test("rejects malformed JSON and non-object payloads", () => {
    for (const content of ["{not json", "", "null", "[]", '"form"', undefined, null]) {
      assert.equal(validateAiFormStructure(content).success, false, `content ${JSON.stringify(content)}`);
    }
  });

  test("tolerates a markdown code fence around otherwise valid JSON", () => {
    const fenced = "```json\n" + JSON.stringify(validStructure()) + "\n```";
    assert.deepEqual(parseAiJson(fenced), validStructure());
    assert.equal(validateAiFormStructure(fenced).success, true);
  });
});

describe("POST /api/forms/event/:eventId/generate (#192)", () => {
  const generate = formsRouter.stack.find(
    ({ route }) => route?.path === "/event/:eventId/generate" && route.methods.post
  ).route.stack.at(-1).handle;

  const originalCreate = openRouterClient.chat.completions.create;
  after(() => {
    openRouterClient.chat.completions.create = originalCreate;
  });

  async function generateWith(t, aiContent) {
    t.mock.method(Event, "findById", async () => ({ _id: "event-1", organizer: "u-owner", title: "Hack" }));
    openRouterClient.chat.completions.create = async () =>
      aiContent === undefined ? { choices: [] } : { choices: [{ message: { content: aiContent } }] };

    const req = {
      params: { eventId: "event-1" },
      user: { _id: "u-owner", role: "organizer" },
      body: { formType: "registration", targetAudience: "participants", prompt: "Collect names and sizes" },
    };
    const result = {};
    const res = {
      status(code) {
        result.status = code;
        return this;
      },
      json(data) {
        result.data = data;
      },
    };
    await generate(req, res, (error) => {
      result.error = error;
    });
    return result;
  }

  test("returns only the validated, normalized structure", async (t) => {
    const result = await generateWith(t, JSON.stringify({ ...validStructure(), injected: true }));

    assert.equal(result.error, undefined);
    assert.equal(result.status, 200);
    assert.equal(result.data.success, true);
    assert.deepEqual(result.data.formStructure, validStructure());
    assert.equal(result.data.aiUsage?.feature, "form_generation");
    assert.equal(result.data.aiUsage?.exceeded, false);
    assert.ok(result.data.aiUsage?.resetAt);
    assert.ok(result.data.aiUsage?.limits?.requests);
    assert.ok(result.data.aiUsage?.limits?.tokens);
  });

  for (const [name, content] of [
    ["malformed JSON", "{\"title\": \"Broken\""],
    ["an invalid field type", JSON.stringify({ title: "T", fields: [{ label: "A", type: "slider" }] })],
    ["a missing label", JSON.stringify({ title: "T", fields: [{ type: "text" }] })],
    ["a choice field without options", JSON.stringify({ title: "T", fields: [{ label: "Pick", type: "radio" }] })],
    ["a non-array fields value", JSON.stringify({ title: "T", fields: "Name" })],
    ["no choices in the AI response", undefined],
  ]) {
    test(`returns a retryable 502 for ${name}`, async (t) => {
      const result = await generateWith(t, content);

      assert.equal(result.status, undefined);
      assert.equal(result.error?.statusCode, 502);
      assert.equal(result.error.message, INVALID_AI_FORM_MESSAGE);
    });
  }
});
