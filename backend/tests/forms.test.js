const { test, describe, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const Form = require("../models/Form");
const FormResponse = require("../models/FormResponse");
const Event = require("../models/Event");
const emailService = require("../utils/emailService");
const openRouterClient = require("../utils/openRouterClient");
const formsRouter = require("../routes/forms");
const { errorHandler } = require("../utils/errorHandler");

// Invoke Express router directly without binding TCP ports
async function invokeRouter(method, path, body = {}, user = null) {
  return new Promise((resolve) => {
    const req = {
      method: method.toUpperCase(),
      url: path,
      originalUrl: `/api/forms${path}`,
      body,
      headers: {},
      user,
    };

    const res = {
      statusCode: 200,
      _headers: {},
      setHeader(k, v) {
        this._headers[k.toLowerCase()] = v;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        resolve({ status: this.statusCode, headers: this._headers, data });
      },
      send(data) {
        resolve({ status: this.statusCode, headers: this._headers, data });
      },
    };

    formsRouter.handle(req, res, (err) => {
      if (err) {
        errorHandler(err, req, res, () => {});
      } else {
        resolve({ status: 404, headers: res._headers, data: { success: false, message: "Not found" } });
      }
    });
  });
}

describe("Form & FormResponse Model Validation", () => {
  const validEventId = new mongoose.Types.ObjectId();

  test("accepts all supported field types (text, email, dropdown, checkbox, radio, textarea)", () => {
    const form = new Form({
      event: validEventId,
      title: "Hackathon Registration",
      description: "Please fill out all fields",
      formType: "registration",
      targetAudience: "participants",
      isPublished: true,
      fields: [
        { label: "Full Name", type: "text", required: true, placeholder: "Jane Doe" },
        { label: "Email", type: "email", required: true },
        { label: "T-Shirt Size", type: "dropdown", options: ["S", "M", "L"], required: true },
        { label: "Tracks", type: "checkbox", options: ["AI", "Web3"] },
        { label: "Experience", type: "radio", options: ["Beginner", "Pro"] },
        { label: "Bio", type: "textarea", placeholder: "Tell us about yourself" },
      ],
    });

    const err = form.validateSync();
    assert.equal(err, undefined);
    assert.equal(form.fields.length, 6);
  });

  test("rejects invalid field type", () => {
    const form = new Form({
      event: validEventId,
      title: "Bad Form",
      fields: [{ label: "Secret", type: "password_invalid" }],
    });

    const err = form.validateSync();
    assert.ok(err);
    assert.ok(err.errors["fields.0.type"]);
  });

  test("requires title, event reference, and field label", () => {
    const form = new Form({
      fields: [{ type: "text" }],
    });

    const err = form.validateSync();
    assert.ok(err);
    assert.ok(err.errors.event);
    assert.ok(err.errors.title);
    assert.ok(err.errors["fields.0.label"]);
  });

  test("applies expected schema defaults", () => {
    const form = new Form({
      event: validEventId,
      title: "Default Check",
      fields: [{ label: "Name", type: "text" }],
    });

    assert.equal(form.formType, "custom");
    assert.equal(form.targetAudience, "public");
    assert.equal(form.isPublished, false);
    assert.equal(form.fields[0].required, false);
    assert.deepEqual(form.fields[0].options, []);
  });

  test("FormResponse requires form reference and answers", () => {
    const emptyResponse = new FormResponse({});
    const err = emptyResponse.validateSync();
    assert.ok(err);
    assert.ok(err.errors.form);
    assert.ok(err.errors.answers);
  });
});

describe("Form Public & Response Routes (Offline Mocked)", () => {
  let originals;
  let sentMail;

  beforeEach(() => {
    originals = {
      formFindById: Form.findById,
      formCreate: Form.create,
      formFind: Form.find,
      responseCreate: FormResponse.create,
      responseFind: FormResponse.find,
      eventFindById: Event.findById,
      sendMailHelper: emailService.sendMailHelper,
      aiCreate: openRouterClient.chat.completions.create,
    };
    sentMail = [];
    emailService.sendMailHelper = async (message) => {
      sentMail.push(message);
    };
  });

  afterEach(() => {
    Form.findById = originals.formFindById;
    Form.create = originals.formCreate;
    Form.find = originals.formFind;
    FormResponse.create = originals.responseCreate;
    FormResponse.find = originals.responseFind;
    Event.findById = originals.eventFindById;
    emailService.sendMailHelper = originals.sendMailHelper;
    openRouterClient.chat.completions.create = originals.aiCreate;
  });

  test("GET /api/forms/:formId returns 404 when form does not exist", async () => {
    Form.findById = () => ({
      populate: async () => null,
    });

    const res = await invokeRouter("GET", "/507f1f77bcf86cd799439011");
    assert.equal(res.status, 404);
    assert.equal(res.data.success, false);
  });

  test("GET /api/forms/:formId rejects unpublished forms with 400", async () => {
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        title: "Draft Form",
        isPublished: false,
      }),
    });

    const res = await invokeRouter("GET", "/507f1f77bcf86cd799439011");
    assert.equal(res.status, 400);
    assert.match(res.data.message, /not currently accepting submissions/i);
  });

  test("GET /api/forms/:formId returns published form", async () => {
    const publishedForm = {
      _id: "507f1f77bcf86cd799439011",
      title: "Published Form",
      isPublished: true,
      fields: [{ label: "Name", type: "text", required: true }],
    };
    Form.findById = () => ({
      populate: async () => publishedForm,
    });

    const res = await invokeRouter("GET", "/507f1f77bcf86cd799439011");
    assert.equal(res.status, 200);
    assert.equal(res.data.success, true);
    assert.equal(res.data.form.title, "Published Form");
  });

  test("POST /api/forms/:formId/respond rejects unpublished form", async () => {
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        isPublished: false,
        fields: [],
      }),
    });

    const res = await invokeRouter("POST", "/507f1f77bcf86cd799439011/respond", {
      answers: { Name: "Alice" },
    });
    assert.equal(res.status, 400);
    assert.match(res.data.message, /closed/i);
  });

  test("POST /api/forms/:formId/respond rejects missing answers payload", async () => {
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        isPublished: true,
        fields: [{ label: "Name", type: "text", required: true }],
      }),
    });

    const res = await invokeRouter("POST", "/507f1f77bcf86cd799439011/respond", {});
    assert.equal(res.status, 400);
    assert.match(res.data.message, /valid key-value object/i);
  });

  test("POST /api/forms/:formId/respond rejects malformed non-object or array answers and never persists", async () => {
    let createCalled = false;
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        isPublished: true,
        fields: [{ label: "Name", type: "text", required: false }],
      }),
    });
    FormResponse.create = async () => {
      createCalled = true;
      return {};
    };

    for (const badAnswers of [[], "string-payload", 123, null]) {
      const res = await invokeRouter("POST", "/507f1f77bcf86cd799439011/respond", {
        answers: badAnswers,
      });
      assert.equal(res.status, 400);
      assert.equal(createCalled, false);
    }
  });

  test("POST /api/forms/:formId/respond enforces required fields", async () => {
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        isPublished: true,
        fields: [
          { label: "Full Name", type: "text", required: true },
          { label: "Notes", type: "textarea", required: false },
        ],
      }),
    });

    const res = await invokeRouter("POST", "/507f1f77bcf86cd799439011/respond", {
      answers: { "Full Name": "", Notes: "Optional" },
    });
    assert.equal(res.status, 400);
    assert.match(res.data.message, /Full Name.*required/i);
  });

  test("POST /api/forms/:formId/respond persists valid response without real email", async () => {
    let createdPayload = null;
    Form.findById = () => ({
      populate: async () => ({
        _id: "507f1f77bcf86cd799439011",
        title: "Feedback Form",
        isPublished: true,
        fields: [
          { label: "Full Name", type: "text", required: true },
          { label: "Tracks", type: "checkbox", required: false },
        ],
        event: {
          title: "WSOC 2026",
          organizer: { email: "org@example.com" },
        },
      }),
    });
    FormResponse.create = async (payload) => {
      createdPayload = payload;
      return { _id: "resp123", ...payload };
    };
    const res = await invokeRouter("POST", "/507f1f77bcf86cd799439011/respond", {
      answers: { "Full Name": "Ada Lovelace", Tracks: ["AI", "Web3"] },
    });

    assert.equal(res.status, 201);
    assert.equal(res.data.success, true);
    assert.equal(createdPayload.form, "507f1f77bcf86cd799439011");
    assert.deepEqual(createdPayload.answers, {
      "Full Name": "Ada Lovelace",
      Tracks: ["AI", "Web3"],
    });
    assert.deepEqual(sentMail, [{
      to: "org@example.com",
      subject: "New Form Response: WSOC 2026",
      text: "Someone submitted a new response to your form: Feedback Form.",
    }]);
  });
});
