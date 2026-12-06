process.env.NODE_ENV = "test";

const { test, describe, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const Event = require("../models/Event");
const emailService = require("../utils/emailService");
const openRouterClient = require("../utils/openRouterClient");
const formsRouter = require("../routes/forms");

const User = require("../models/User");
const Form = require("../models/Form");
const FormResponse = require("../models/FormResponse");
const { errorHandler } = require("../utils/errorHandler");

function makeQuery(result) {
  const query = {
    select: () => query,
    populate: () => query,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    catch: (reject) => Promise.resolve(result).catch(reject),
  };
  return query;
}

describe("Form response pagination and CSV streaming", () => {
  let server;
  let baseUrl;
  let mockResponses = [];
  let cursorCalls = 0;
  let awaitedQueryCalls = 0;
  let lastCursorOptions = null;
  let lastSort = null;
  let lastSkip = null;
  let lastLimit = null;

  const mockUsers = {
    "u-owner": {
      _id: "u-owner",
      role: "organizer",
      email: "owner@forms.test",
      isVerified: true,
    },
    "u-other": {
      _id: "u-other",
      role: "organizer",
      email: "other@forms.test",
      isVerified: true,
    },
    "u-admin": {
      _id: "u-admin",
      role: "admin",
      email: "admin@forms.test",
      isVerified: true,
    },
  };

  const mockForm = {
    _id: "form-1",
    title: "Response export test",
    event: { _id: "event-1", organizer: "u-owner" },
    fields: [
      { label: "Email" },
      { label: "Notes" },
      { label: "Choices" },
    ],
  };

  const originals = {
    userFindById: User.findById,
    formFindById: Form.findById,
    responseFind: FormResponse.find,
    responseCountDocuments: FormResponse.countDocuments,
  };

  const signToken = (id) =>
    jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: "1h" });

  const makeResponse = (id, submittedAt, answers = {}) => ({
    _id: id,
    form: "form-1",
    submittedAt: new Date(submittedAt),
    answers,
  });

  const sortRows = (rows, sort) => {
    const entries = Object.entries(sort || {});
    return rows.sort((left, right) => {
      for (const [field, direction] of entries) {
        const a = left[field] instanceof Date
          ? left[field].getTime()
          : String(left[field] ?? "");
        const b = right[field] instanceof Date
          ? right[field].getTime()
          : String(right[field] ?? "");
        if (a < b) return -1 * direction;
        if (a > b) return 1 * direction;
      }
      return 0;
    });
  };

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || "test-jwt-secret-key-minimum-32-chars";

    User.findById = (id) => makeQuery(mockUsers[id?.toString()] || null);
    Form.findById = (id) => makeQuery(id?.toString() === "form-1" ? mockForm : null);

    FormResponse.countDocuments = async (filter) =>
      mockResponses.filter((response) => response.form === filter.form.toString()).length;

    FormResponse.find = (filter) => {
      let rows = mockResponses.filter(
        (response) => response.form === filter.form.toString()
      );
      const query = {
        sort: (spec) => {
          lastSort = spec;
          rows = sortRows([...rows], spec);
          return query;
        },
        skip: (amount) => {
          lastSkip = amount;
          rows = rows.slice(amount);
          return query;
        },
        limit: (amount) => {
          lastLimit = amount;
          rows = rows.slice(0, amount);
          return query;
        },
        lean: () => query,
        then: (resolve, reject) => {
          awaitedQueryCalls += 1;
          return Promise.resolve(rows).then(resolve, reject);
        },
        cursor: (options) => {
          cursorCalls += 1;
          lastCursorOptions = options;
          const cursorRows = [...rows];
          let index = 0;
          return {
            async next() {
              return cursorRows[index++] || null;
            },
            async close() {},
            async *[Symbol.asyncIterator]() {
              while (index < cursorRows.length) {
                yield cursorRows[index++];
              }
            },
          };
        },
      };
      return query;
    };

    const app = express();
    app.use("/api/forms", require("../routes/forms"));
    app.use(errorHandler);

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    User.findById = originals.userFindById;
    Form.findById = originals.formFindById;
    FormResponse.find = originals.responseFind;
    FormResponse.countDocuments = originals.responseCountDocuments;
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  const getHeaders = (userId) => ({
    Authorization: `Bearer ${signToken(userId)}`,
  });

  const seedOrderedResponses = () => {
    mockResponses = [
      makeResponse("r1", "2026-01-01T10:00:00.000Z"),
      makeResponse("r2", "2026-01-03T10:00:00.000Z"),
      makeResponse("r3", "2026-01-03T10:00:00.000Z"),
      makeResponse("r4", "2026-01-02T10:00:00.000Z"),
      makeResponse("r5", "2026-01-01T10:00:00.000Z"),
    ];
    lastSort = null;
    lastSkip = null;
    lastLimit = null;
  };

  test("returns the requested page in stable submittedAt and _id order with metadata", async () => {
    seedOrderedResponses();

    const response = await fetch(
      `${baseUrl}/api/forms/form-1/responses?page=2&limit=2`,
      { headers: getHeaders("u-owner") }
    );
    assert.equal(response.status, 200);

    const body = await response.json();
    assert.deepEqual(body.responses.map((item) => item._id), ["r4", "r5"]);
    assert.equal(body.count, 5);
    assert.equal(body.totalCount, 5);
    assert.deepEqual(body.pagination, {
      page: 2,
      currentPage: 2,
      limit: 2,
      totalPages: 3,
      totalCount: 5,
    });
    assert.deepEqual(lastSort, { submittedAt: -1, _id: -1 });
    assert.equal(lastSkip, 2);
    assert.equal(lastLimit, 2);
  });

  test("uses safe defaults for invalid page and limit query values", async () => {
    seedOrderedResponses();

    const response = await fetch(
      `${baseUrl}/api/forms/form-1/responses?page=0&limit=not-a-number`,
      { headers: getHeaders("u-owner") }
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.pagination.currentPage, 1);
    assert.equal(body.pagination.limit, 20);
    assert.equal(body.pagination.totalPages, 1);
    assert.equal(body.responses.length, 5);
  });

  test("caps requested page size at 100", async () => {
    mockResponses = Array.from({ length: 105 }, (_, index) =>
      makeResponse(`r-${index + 1}`, new Date(2026, 0, 1, 0, index).toISOString())
    );

    const response = await fetch(
      `${baseUrl}/api/forms/form-1/responses?limit=500`,
      { headers: getHeaders("u-owner") }
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.responses.length, 100);
    assert.equal(body.pagination.limit, 100);
    assert.equal(body.pagination.totalCount, 105);
    assert.equal(body.pagination.totalPages, 2);
  });

  test("returns an empty response page for out-of-range page numbers", async () => {
    seedOrderedResponses();

    const response = await fetch(
      `${baseUrl}/api/forms/form-1/responses?page=9&limit=2`,
      { headers: getHeaders("u-owner") }
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body.responses, []);
    assert.equal(body.pagination.currentPage, 9);
    assert.equal(body.pagination.totalPages, 3);
    assert.equal(body.totalCount, 5);
  });

  test("returns an empty first page and zero total pages when the form has no responses", async () => {
    mockResponses = [];

    const response = await fetch(`${baseUrl}/api/forms/form-1/responses`, {
      headers: getHeaders("u-owner"),
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body.responses, []);
    assert.equal(body.pagination.currentPage, 1);
    assert.equal(body.pagination.totalPages, 0);
    assert.equal(body.totalCount, 0);
  });

  test("preserves owner and admin access while rejecting another organizer", async () => {
    seedOrderedResponses();

    const forbidden = await fetch(
      `${baseUrl}/api/forms/form-1/responses`,
      { headers: getHeaders("u-other") }
    );
    assert.equal(forbidden.status, 403);

    const allowedAdmin = await fetch(
      `${baseUrl}/api/forms/form-1/responses`,
      { headers: getHeaders("u-admin") }
    );
    assert.equal(allowedAdmin.status, 200);
  });

  test("streams CSV rows from a cursor with proper CSV escaping", async () => {
    mockResponses = [
      makeResponse("r-2", "2026-02-02T12:00:00.000Z", {
        Email: "second@example.test",
        Notes: 'Includes, comma and "quoted" text',
        Choices: ["red", "blue"],
      }),
      makeResponse("r-1", "2026-02-01T12:00:00.000Z", {
        Email: "first@example.test",
        Notes: "Simple note",
        Choices: [],
      }),
    ];
    cursorCalls = 0;
    awaitedQueryCalls = 0;

    const response = await fetch(
      `${baseUrl}/api/forms/form-1/export`,
      { headers: getHeaders("u-owner") }
    );
    const csv = await response.text();

    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/csv/);
    assert.match(response.headers.get("content-disposition"), /responses-form-1\.csv/);
    assert.equal(cursorCalls, 1);
    assert.equal(awaitedQueryCalls, 0, "export must not await a fully materialized query");
    assert.deepEqual(lastSort, { submittedAt: -1, _id: -1 });
    assert.equal(lastCursorOptions.batchSize, 250);
    assert.match(csv, /"Response ID","Date Submitted","Email","Notes","Choices"/);
    assert.match(csv, /"r-2","2026-02-02T12:00:00\.000Z","second@example\.test","Includes, comma and ""quoted"" text","red; blue"/);
    assert.match(csv, /"r-1","2026-02-01T12:00:00\.000Z","first@example\.test","Simple note",""/);
  });

  test("enforces ownership before starting a CSV cursor", async () => {
    seedOrderedResponses();
    cursorCalls = 0;

    const response = await fetch(
      `${baseUrl}/api/forms/form-1/export`,
      { headers: getHeaders("u-other") }
    );

    assert.equal(response.status, 403);
    assert.equal(cursorCalls, 0);
  });
  test("neutralizes spreadsheet formulas in exported participant answers", async () => {
    mockForm.fields.push({ label: "Formula" });
    mockResponses = [
      makeResponse("formula-1", "2026-02-03T12:00:00.000Z", { Formula: "=1+1" }),
      makeResponse("formula-2", "2026-02-02T12:00:00.000Z", { Formula: "+SUM(1,1)" }),
      makeResponse("formula-3", "2026-02-01T12:00:00.000Z", { Formula: "-1+1" }),
      makeResponse("formula-4", "2026-01-31T12:00:00.000Z", { Formula: "@SUM(1,1)" }),
    ];

    try {
      const response = await fetch(`${baseUrl}/api/forms/form-1/export`, {
        headers: getHeaders("u-owner"),
      });
      const csv = await response.text();

      assert.equal(response.status, 200);
      for (const formula of ["=1+1", "+SUM(1,1)", "-1+1", "@SUM(1,1)"]) {
        assert.ok(csv.includes("'" + formula), "expected sanitized CSV value for " + formula);
      }
    } finally {
      mockForm.fields.pop();
    }
  });
});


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
          { label: "Tracks", type: "checkbox", options: ["AI", "Web3"], required: false },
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
