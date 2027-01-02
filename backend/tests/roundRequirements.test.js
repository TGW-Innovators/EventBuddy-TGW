const { test, describe, mock, after } = require("node:test");
const assert = require("node:assert/strict");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const Round = require("../models/Round");
const Submission = require("../models/Submission");
const storageService = require("../utils/storageService");
const screeningQueue = require("../utils/screeningQueue");
const emailService = require("../utils/emailService");
const emailTemplates = require("../templates/emails/emailTemplates");
const { optionalValidateFileContent } = require("../middlewares/fileUpload");
const {
  parseRoundSubmissionRequirements,
  validateSubmissionAgainstRound,
} = require("../utils/roundRequirements");

const originalConfirmation = Object.getOwnPropertyDescriptor(
  emailTemplates,
  "submissionConfirmationTemplate"
);
Object.defineProperty(emailTemplates, "submissionConfirmationTemplate", {
  value: () => "<p>Submission received</p>",
  configurable: true,
});
mock.method(emailService, "sendMailHelper", async () => {});
after(() => {
  mock.restoreAll();
  if (originalConfirmation) {
    Object.defineProperty(
      emailTemplates,
      "submissionConfirmationTemplate",
      originalConfirmation
    );
  } else {
    delete emailTemplates.submissionConfirmationTemplate;
  }
});

const roundsRouter = require("../routes/rounds");
const submissionsRouter = require("../routes/submissions");

const createRoundHandler = roundsRouter.stack.find(
  ({ route }) => route?.path === "/event/:eventId" && route.methods.post
).route.stack.at(-1).handle;

const updateRoundHandler = roundsRouter.stack.find(
  ({ route }) => route?.path === "/:roundId" && route.methods.put
).route.stack.at(-1).handle;

const createSubmissionHandler = submissionsRouter.stack.find(
  ({ route }) => route?.path === "/event/:eventId" && route.methods.post
).route.stack.at(-1).handle;

const eventId = "000000000000000000000001";
const organizerId = "000000000000000000000002";
const roundId = "000000000000000000000011";
const registrationId = "000000000000000000000021";

describe("Round submissionRequirements validation & persistence (#279)", () => {
  test("parseRoundSubmissionRequirements validates types and rejects unknown keys", () => {
    assert.deepEqual(parseRoundSubmissionRequirements(undefined).value, {
      requireRepoUrl: true,
      requireDemoUrl: false,
      requireVideoUrl: false,
      requirePitchDeck: false,
    });
    assert.equal(parseRoundSubmissionRequirements(undefined, { omitIfUndefined: true }).value, undefined);
    assert.match(parseRoundSubmissionRequirements([]).error, /must be an object/);
    assert.match(parseRoundSubmissionRequirements("bad").error, /must be an object/);
    assert.match(parseRoundSubmissionRequirements({ unknownFlag: true }).error, /Unknown/);
    assert.match(
      parseRoundSubmissionRequirements({ requireDemoUrl: "yes" }).error,
      /must be a boolean/
    );
  });

  test("POST /api/rounds/event/:eventId persists valid flags and rejects non-boolean flags", async (t) => {
    t.mock.method(Event, "findById", async () => ({
      _id: eventId,
      organizer: organizerId,
    }));
    t.mock.method(Round, "findOne", () => ({
      sort: () => ({ select: () => ({ lean: async () => null }) }),
    }));
    const createMock = t.mock.method(Round, "create", async (data) => ({
      _id: roundId,
      ...data,
    }));

    const validReq = {
      params: { eventId },
      user: { _id: organizerId, role: "organizer" },
      body: {
        name: "Finals",
        submissionRequirements: {
          requireRepoUrl: true,
          requireDemoUrl: true,
          requireVideoUrl: false,
          requirePitchDeck: true,
        },
      },
    };
    const validRes = {
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.payload = payload;
      },
    };
    let validErr;
    await createRoundHandler(validReq, validRes, (err) => {
      validErr = err;
    });
    assert.equal(validErr, undefined);
    assert.equal(validRes.statusCode, 201);
    assert.deepEqual(createMock.mock.calls[0].arguments[0].submissionRequirements, {
      requireRepoUrl: true,
      requireDemoUrl: true,
      requireVideoUrl: false,
      requirePitchDeck: true,
    });

    const badReq = {
      ...validReq,
      body: { name: "Finals", submissionRequirements: { requirePitchDeck: "true" } },
    };
    let badErr;
    await createRoundHandler(badReq, validRes, (err) => {
      badErr = err;
    });
    assert.equal(badErr?.statusCode, 400);
    assert.match(badErr.message, /must be a boolean/);
  });

  test("PUT /api/rounds/:roundId merges boolean requirement updates and rejects invalid values", async (t) => {
    const roundDoc = {
      _id: roundId,
      event: { organizer: organizerId },
      submissionRequirements: {
        requireRepoUrl: true,
        requireDemoUrl: false,
        requireVideoUrl: false,
        requirePitchDeck: false,
      },
      save: async () => roundDoc,
    };
    t.mock.method(Round, "findById", () => ({
      populate: async () => roundDoc,
    }));

    const req = {
      params: { roundId },
      user: { _id: organizerId, role: "organizer" },
      body: { submissionRequirements: { requireDemoUrl: true, requirePitchDeck: true } },
    };
    const res = {
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.payload = payload;
      },
    };
    let err;
    await updateRoundHandler(req, res, (e) => {
      err = e;
    });
    assert.equal(err, undefined);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(roundDoc.submissionRequirements, {
      requireRepoUrl: true,
      requireDemoUrl: true,
      requireVideoUrl: false,
      requirePitchDeck: true,
    });

    let invalidErr;
    await updateRoundHandler(
      { ...req, body: { submissionRequirements: { requireVideoUrl: 1 } } },
      res,
      (e) => {
        invalidErr = e;
      }
    );
    assert.equal(invalidErr?.statusCode, 400);
  });
});

describe("Submission route round requirement enforcement (#279)", () => {
  function setupSubmissionMocks(t, submissionRequirements) {
    t.mock.method(Event, "findById", async () => ({
      _id: eventId,
      status: "published",
      title: "Hackathon",
    }));
    t.mock.method(Registration, "findOne", async () => ({
      _id: registrationId,
      participant: "participant-1",
      registrationType: "individual",
    }));
    t.mock.method(Round, "findOne", () => ({
      lean: async () => ({
        _id: roundId,
        status: "active",
        acceptedParticipantCount: 0,
        submissionDeadline: null,
        submissionRequirements,
      }),
    }));
    t.mock.method(Round, "findOneAndUpdate", async () => ({ acceptedParticipantCount: 1 }));
    t.mock.method(Submission, "findOne", async () => null);
    t.mock.method(screeningQueue, "enqueue", () => {});

    return {
      upload: t.mock.method(storageService, "upload", async () => "https://files.example.test/deck.pdf"),
      create: t.mock.method(Submission, "create", async (data) => ({ _id: "sub-1", ...data })),
    };
  }

  async function invokeSubmit({ body = {}, file = null } = {}) {
    const req = {
      params: { eventId },
      user: { _id: "participant-1", name: "User", email: "user@example.test" },
      body: { projectTitle: "App", projectDescription: "Desc", roundId, ...body },
      file,
    };
    const out = {};
    const res = {
      status(code) {
        out.status = code;
        return this;
      },
      json(data) {
        out.data = data;
      },
    };
    await createSubmissionHandler(req, res, (error) => {
      out.error = error;
    });
    return out;
  }

  test("optionalValidateFileContent skips missing file when middleware runs", (_, done) => {
    optionalValidateFileContent({ file: undefined }, {}, (err) => {
      assert.equal(err, undefined);
      done();
    });
  });

  test("allows file-less submission when requirePitchDeck is false and enforces required URLs", async (t) => {
    const { upload, create } = setupSubmissionMocks(t, {
      requireRepoUrl: true,
      requireDemoUrl: true,
      requireVideoUrl: true,
      requirePitchDeck: false,
    });

    const missingRepo = await invokeSubmit({ body: { demoUrl: "https://d.test", videoUrl: "https://v.test" } });
    assert.equal(missingRepo.error?.statusCode, 400);
    assert.match(missingRepo.error.message, /repository URL/i);

    const missingDemo = await invokeSubmit({ body: { repoUrl: "https://r.test", videoUrl: "https://v.test" } });
    assert.equal(missingDemo.error?.statusCode, 400);
    assert.match(missingDemo.error.message, /demo URL/i);

    const missingVideo = await invokeSubmit({ body: { repoUrl: "https://r.test", demoUrl: "https://d.test" } });
    assert.equal(missingVideo.error?.statusCode, 400);
    assert.match(missingVideo.error.message, /video URL/i);

    assert.equal(upload.mock.callCount(), 0);

    const valid = await invokeSubmit({
      body: {
        repoUrl: "https://github.com/org/repo",
        demoUrl: "https://demo.example.test",
        videoUrl: "https://youtu.be/demo",
      },
      file: null,
    });
    assert.equal(valid.error, undefined);
    assert.equal(valid.status, 201);
    assert.equal(upload.mock.callCount(), 0);
    assert.equal(create.mock.calls[0].arguments[0].fileUrl, "");
  });

  test("rejects missing file before upload when requirePitchDeck is true", async (t) => {
    const { upload, create } = setupSubmissionMocks(t, {
      requireRepoUrl: false,
      requireDemoUrl: false,
      requireVideoUrl: false,
      requirePitchDeck: true,
    });

    const missingFile = await invokeSubmit({ body: {}, file: null });
    assert.equal(missingFile.error?.statusCode, 400);
    assert.match(missingFile.error.message, /Pitch deck file is required/i);
    assert.equal(upload.mock.callCount(), 0);
    assert.equal(create.mock.callCount(), 0);

    const withFile = await invokeSubmit({
      body: {},
      file: { originalname: "deck.pdf", size: 1024 },
    });
    assert.equal(withFile.status, 201);
    assert.equal(upload.mock.callCount(), 1);
  });

  test("covers all 16 boolean flag combinations cleanly via validateSubmissionAgainstRound", () => {
    for (let mask = 0; mask < 16; mask++) {
      const reqs = {
        requireRepoUrl: Boolean(mask & 1),
        requireDemoUrl: Boolean(mask & 2),
        requireVideoUrl: Boolean(mask & 4),
        requirePitchDeck: Boolean(mask & 8),
      };
      const round = { submissionRequirements: reqs };
      const fullPayload = {
        repoUrl: "https://github.com/org/repo",
        demoUrl: "https://demo.test",
        videoUrl: "https://video.test",
        hasFile: true,
      };
      assert.equal(validateSubmissionAgainstRound(round, fullPayload).error, null);

      const minimalAllowed = validateSubmissionAgainstRound(round, {
        repoUrl: reqs.requireRepoUrl ? "https://github.com/org/repo" : "",
        demoUrl: reqs.requireDemoUrl ? "https://demo.test" : "",
        videoUrl: reqs.requireVideoUrl ? "https://video.test" : "",
        hasFile: reqs.requirePitchDeck,
      });
      assert.equal(minimalAllowed.error, null);
    }

    // Round with no specific submissionRequirements configured allows empty optional fields
    assert.equal(
      validateSubmissionAgainstRound(
        { submissionRequirements: undefined },
        { repoUrl: "", demoUrl: "", videoUrl: "", hasFile: false }
      ).error,
      null
    );
  });

  test("API route rejects malformed URLs and unsupported protocols before upload while accepting valid http/https URLs", async (t) => {
    const { upload, create } = setupSubmissionMocks(t, {
      requireRepoUrl: true,
      requireDemoUrl: true,
      requireVideoUrl: true,
      requirePitchDeck: false,
    });

    for (const [field, validBase] of [
      ["repoUrl", { demoUrl: "https://demo.example.com", videoUrl: "https://youtu.be/demo" }],
      ["demoUrl", { repoUrl: "https://github.com/org/repo", videoUrl: "https://youtu.be/demo" }],
      ["videoUrl", { repoUrl: "https://github.com/org/repo", demoUrl: "http://localhost:3000/demo" }],
    ]) {
      for (const badValue of [
        "not-a-url",
        "github.com/org/repo",
        "https://",
        "https://example .com/path",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "ftp://files.example.com/archive.zip",
        "file:///etc/passwd",
      ]) {
        const res = await invokeSubmit({ body: { ...validBase, [field]: badValue }, file: null });
        assert.equal(res.error?.statusCode, 400, `${field}=${badValue} should return 400`);
        assert.match(res.error.message, /valid http:\/\/ or https:\/\/ URL/i);
      }
    }

    assert.equal(upload.mock.callCount(), 0);
    assert.equal(create.mock.callCount(), 0);

    const validHttp = await invokeSubmit({
      body: {
        repoUrl: "http://localhost:3000/org/repo",
        demoUrl: "https://demo.example.com/app?round=1",
        videoUrl: "https://youtu.be/abc123?t=10",
      },
      file: null,
    });
    assert.equal(validHttp.error, undefined);
    assert.equal(validHttp.status, 201);
    assert.equal(create.mock.callCount(), 1);
  });
});
