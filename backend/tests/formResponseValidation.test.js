const { test } = require("node:test");
const assert = require("node:assert/strict");
const Form = require("../models/Form");
const FormResponse = require("../models/FormResponse");
const formsRouter = require("../routes/forms");
const { validateFormAnswers } = require("../utils/formResponseValidation");

const fields = [
  { label: "Full name", type: "text", required: true },
  { label: "Email address", type: "email", required: true },
  { label: "Track", type: "dropdown", options: ["AI", "Web", "Cloud"], required: true },
  { label: "Skills", type: "checkbox", options: ["Python", "React", "Node.js"], required: false },
  { label: "Attendance", type: "radio", options: ["Online", "In person"], required: true },
  { label: "Additional details", type: "textarea", required: false },
];

const validAnswers = {
  "Full name": "Nandani Naula",
  "Email address": "nandani@example.com",
  Track: "AI",
  Skills: ["Python", "React"],
  Attendance: "Online",
  "Additional details": "Looking forward to the event.",
};

function getResponseHandler() {
  const routeLayer = formsRouter.stack.find(
    (layer) => layer.route && layer.route.path === "/:formId/respond"
  );

  assert.ok(routeLayer, "public form response route should be registered");
  const postLayer = routeLayer.route.stack.find((layer) => layer.method === "post");
  assert.ok(postLayer, "public form response POST handler should be registered");
  return postLayer.handle;
}

async function invokeResponseHandler(handler, answers, form) {
  const originalFindById = Form.findById;
  const originalCreate = FormResponse.create;
  let createCalls = 0;
  let createdDocument = null;

  Form.findById = () => ({
    populate: async () => form,
  });
  FormResponse.create = async (document) => {
    createCalls += 1;
    createdDocument = document;
    return { _id: "response-1", ...document };
  };

  const response = {
    statusCode: null,
    body: null,
    error: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };

  try {
    await handler(
      { params: { formId: "form-1" }, body: { answers } },
      response,
      (error) => {
        response.error = error;
      }
    );
    return { response, createCalls, createdDocument };
  } finally {
    Form.findById = originalFindById;
    FormResponse.create = originalCreate;
  }
}

test("accepts valid answers for every supported field type", () => {
  const result = validateFormAnswers(fields, validAnswers);

  assert.equal(result.success, true);
  assert.deepEqual(result.data, validAnswers);
});

test("trims email addresses before storing valid answers", () => {
  const result = validateFormAnswers(fields, {
    ...validAnswers,
    "Email address": "  nandani@example.com  ",
  });

  assert.equal(result.success, true);
  assert.equal(result.data["Email address"], "nandani@example.com");
});

test("rejects non-string values for text and textarea fields", () => {
  for (const [label, value] of [
    ["Full name", 123],
    ["Additional details", { text: "not a string" }],
  ]) {
    const result = validateFormAnswers(fields, { ...validAnswers, [label]: value });
    assert.equal(result.success, false, label + " should reject a non-string value");
  }
});

test("rejects malformed and non-string email values", () => {
  for (const value of ["not-an-email", "user@", 42, null]) {
    const result = validateFormAnswers(fields, {
      ...validAnswers,
      "Email address": value,
    });
    assert.equal(result.success, false);
  }
});

test("accepts empty optional email fields used by the public form UI", () => {
  const result = validateFormAnswers(
    [{ label: "Backup email", type: "email", required: false }],
    { "Backup email": "   " }
  );

  assert.equal(result.success, true);
  assert.equal(result.data["Backup email"], "");
});

test("rejects dropdown and radio values outside configured options", () => {
  assert.equal(
    validateFormAnswers(fields, { ...validAnswers, Track: "Security" }).success,
    false
  );
  assert.equal(
    validateFormAnswers(fields, { ...validAnswers, Attendance: "Hybrid" }).success,
    false
  );
  assert.equal(
    validateFormAnswers(fields, { ...validAnswers, Track: ["AI"] }).success,
    false
  );
});

test("checkbox answers must be arrays containing only configured options", () => {
  for (const value of [
    "Python",
    { option: "Python" },
    ["Python", "Security"],
    ["Python", 4],
    ["Python", "Python"],
  ]) {
    const result = validateFormAnswers(fields, { ...validAnswers, Skills: value });
    assert.equal(result.success, false);
  }
});

test("preserves optional empty strings and empty checkbox arrays", () => {
  const optionalFields = fields.map((field) =>
    field.label === "Track" ? { ...field, required: false } : field
  );
  const result = validateFormAnswers(optionalFields, {
    "Full name": "Nandani",
    "Email address": "nandani@example.com",
    Track: "",
    Skills: [],
    Attendance: "Online",
    "Additional details": "",
  });

  assert.equal(result.success, true);
});

test("rejects missing and blank required answers", () => {
  const missing = { ...validAnswers };
  delete missing["Full name"];
  assert.equal(validateFormAnswers(fields, missing).success, false);

  for (const value of ["", "   "]) {
    assert.equal(
      validateFormAnswers(fields, { ...validAnswers, "Full name": value }).success,
      false
    );
  }

  assert.equal(
    validateFormAnswers(fields, { ...validAnswers, "Email address": "" }).success,
    false
  );
});

test("rejects checkbox arrays that are empty when the field is required", () => {
  const requiredCheckboxFields = [
    { label: "Topics", type: "checkbox", options: ["AI", "Web"], required: true },
  ];

  assert.equal(validateFormAnswers(requiredCheckboxFields, { Topics: [] }).success, false);
  assert.equal(
    validateFormAnswers(requiredCheckboxFields, { Topics: ["AI"] }).success,
    true
  );
});

test("rejects unexpected answer keys and non-object answers", () => {
  assert.equal(
    validateFormAnswers(fields, { ...validAnswers, Admin: true }).success,
    false
  );
  assert.equal(validateFormAnswers(fields, null).success, false);
  assert.equal(validateFormAnswers(fields, []).success, false);
  assert.equal(validateFormAnswers(fields, "not an object").success, false);
});

test("rejects field labels that collide with JavaScript object properties", () => {
  const result = validateFormAnswers(
    [{ label: "constructor", type: "text", required: false }],
    {}
  );

  assert.equal(result.success, false);
  assert.match(result.message, /reserved field label/i);
});

test("rejects malformed form definitions instead of accepting ambiguous labels", () => {
  assert.equal(
    validateFormAnswers(
      [
        { label: "Duplicate", type: "text" },
        { label: "Duplicate", type: "email" },
      ],
      { Duplicate: "value" }
    ).success,
    false
  );

  assert.equal(
    validateFormAnswers([{ label: "Unknown", type: "number" }], { Unknown: 1 }).success,
    false
  );
});

test("public response endpoint returns 400 and does not persist invalid answers", async () => {
  const handler = getResponseHandler();
  const form = {
    _id: "form-1",
    title: "WOCS Registration",
    fields,
    isPublished: true,
    event: null,
  };

  const { response, createCalls } = await invokeResponseHandler(
    handler,
    { ...validAnswers, Track: "Not a configured option" },
    form
  );

  assert.equal(response.error.statusCode, 400);
  assert.match(response.error.message, /configured options/i);
  assert.equal(createCalls, 0);
});

test("public response endpoint persists validated answers", async (t) => {
  t.mock.method(Form, "updateOne", async (filter, change) => {
    assert.equal(filter.isPublished, true);
    assert.equal(filter.archivedAt, null);
    assert.equal(change.$set.fieldsLocked, true);
    return { matchedCount: 1 };
  });
  const handler = getResponseHandler();
  const form = {
    _id: "form-1",
    title: "WOCS Registration",
    fields,
    isPublished: true,
    event: null,
  };

  const { response, createCalls, createdDocument } = await invokeResponseHandler(
    handler,
    { ...validAnswers, "Email address": " nandani@example.com " },
    form
  );

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.success, true);
  assert.equal(createCalls, 1);
  assert.equal(createdDocument.answers["Email address"], "nandani@example.com");
});

test("a simultaneous edit prevents saving answers against stale fields", async (t) => {
  t.mock.method(Form, "updateOne", async () => ({ matchedCount: 0 }));
  const { response, createCalls } = await invokeResponseHandler(
    getResponseHandler(), validAnswers, { _id: "form-1", fields, isPublished: true, __v: 1 }
  );
  assert.equal(response.error.statusCode, 409);
  assert.equal(createCalls, 0);
});
