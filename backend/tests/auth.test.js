const { test, describe } = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { protect, authorize } = require("../middlewares/auth");

describe("Authentication & User Model Unit Tests", () => {
  process.env.JWT_SECRET = "test-secret-key-for-testing-purposes-only-32chars";
  process.env.JWT_EXPIRES_IN = "1d";

  test("User OTP generation creates 6-digit code and SHA-256 hashed storage", () => {
    const user = new User({
      name: "Test Participant",
      email: "participant@example.com",
      role: "participant",
    });

    const rawOtp = user.generateOtp();

    assert.strictEqual(typeof rawOtp, "string");
    assert.strictEqual(rawOtp.length, 6);
    assert.match(rawOtp, /^\d{6}$/);

    // Verify stored OTP is hashed
    const expectedHash = crypto.createHash("sha256").update(rawOtp).digest("hex");
    assert.strictEqual(user.otp, expectedHash);
    assert.notStrictEqual(user.otp, rawOtp);

    // Verify expiry is set in the future (within ~10 minutes)
    assert.ok(user.otpExpiry instanceof Date);
    assert.ok(user.otpExpiry.getTime() > Date.now());
    assert.strictEqual(user.otpAttempts, 0);
    assert.strictEqual(user.otpLockUntil, null);
  });

  test("User OTP verification succeeds with valid OTP and fails with invalid OTP", () => {
    const user = new User({
      name: "Test User",
      email: "user@example.com",
    });

    const rawOtp = user.generateOtp();

    // Correct OTP
    assert.strictEqual(user.verifyOtp(rawOtp), true);

    // Incorrect OTP
    assert.strictEqual(user.verifyOtp("000000"), false);
    assert.strictEqual(user.verifyOtp("123456"), false);
  });

  test("User OTP verification fails when expired", () => {
    const user = new User({
      name: "Expired OTP User",
      email: "expired@example.com",
    });

    const rawOtp = user.generateOtp();
    // Force expiry to past
    user.otpExpiry = new Date(Date.now() - 1000);

    assert.strictEqual(user.verifyOtp(rawOtp), false);
  });

  test("OTP attempt counter locks out user after 5 failed attempts", () => {
    const user = new User({
      name: "Lockout Test",
      email: "lockout@example.com",
    });

    user.generateOtp();
    assert.strictEqual(user.isLocked(), false);

    // 4 failed attempts should not lock
    for (let i = 0; i < 4; i++) {
      user.incrementAttempts();
      assert.strictEqual(user.isLocked(), false);
    }

    // 5th failed attempt triggers lockout for 15 minutes
    user.incrementAttempts();
    assert.strictEqual(user.isLocked(), true);
    assert.ok(user.otpLockUntil.getTime() > Date.now() + 14 * 60 * 1000);
  });

  test("OTP attempt reset clears the counter and lockout timestamp", () => {
    const user = new User({
      name: "Reset Attempts User",
      email: "reset-attempts@example.com",
    });

    user.otpAttempts = 3;
    user.otpLockUntil = new Date(Date.now() + 60 * 1000);

    user.resetAttempts();

    assert.strictEqual(user.otpAttempts, 0);
    assert.strictEqual(user.otpLockUntil, null);
    assert.strictEqual(user.isLocked(), false);
  });

  test("Mobile OTP generation and verification", () => {
    const user = new User({
      name: "Mobile Test",
      email: "mobile@example.com",
      phone: "+1234567890",
    });

    const rawMobileOtp = user.generateMobileOtp();
    assert.strictEqual(rawMobileOtp.length, 6);
    assert.strictEqual(user.verifyMobileOtp(rawMobileOtp), true);
    assert.strictEqual(user.verifyMobileOtp("999999"), false);
  });

  test("JWT Generation creates valid verifiable token with payload", () => {
    const user = new User({
      name: "JWT Test User",
      email: "jwt@example.com",
      role: "organizer",
    });

    const token = user.generateJwt();
    assert.strictEqual(typeof token, "string");

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    assert.strictEqual(decoded.id.toString(), user._id.toString());
  });

  test("Profile completion calculation scores correctly for participant and organizer", () => {
    const participant = new User({
      name: "Participant Complete",
      email: "p@example.com",
      role: "participant",
      isMobileVerified: true,
      avatar: "https://example.com/avatar.jpg",
      college: "Tech University",
      degree: "Computer Science",
      skills: ["React", "Node.js", "Docker"],
      githubUrl: "https://github.com/test",
      bio: "Passionate developer",
    });

    const score = participant.calculateCompletionPercentage();
    assert.strictEqual(score, 100);

    const partialUser = new User({
      name: "Partial User",
      email: "partial@example.com",
      role: "participant",
    });

    const partialScore = partialUser.calculateCompletionPercentage();
    assert.strictEqual(partialScore, 20); // Base verified email only
  });
});

describe("Authorization Middleware Unit Tests", () => {
  test("authorize middleware permits allowed role", (t, done) => {
    const middleware = authorize("organizer", "admin");
    const req = { user: { role: "organizer" } };
    const res = {};
    middleware(req, res, (err) => {
      assert.strictEqual(err, undefined);
      done();
    });
  });

  test("authorize middleware rejects unauthorized role with 403", (t, done) => {
    const middleware = authorize("organizer", "admin");
    const req = { user: { role: "participant" } };
    const res = {};
    middleware(req, res, (err) => {
      assert.ok(err);
      assert.strictEqual(err.statusCode, 403);
      assert.match(err.message, /not authorized/i);
      done();
    });
  });

  test("authorize middleware rejects request when user context is missing", (t, done) => {
    const middleware = authorize("admin");
    const req = {};
    const res = {};
    middleware(req, res, (err) => {
      assert.ok(err);
      assert.strictEqual(err.statusCode, 401);
      done();
    });
  });

  test("protect middleware rejects missing authorization header", async () => {
    const req = { headers: {} };
    const res = {};
    let errorReturned = null;
    await protect(req, res, (err) => {
      errorReturned = err;
    });

    assert.ok(errorReturned);
    assert.strictEqual(errorReturned.statusCode, 401);
    assert.match(errorReturned.message, /no token provided/i);
  });
});

describe("GET /api/auth/me participant event stats", () => {
  const Registration = require("../models/Registration");
  const authRouter = require("../routes/auth");
  const meHandler = authRouter.stack.find(
    ({ route }) => route?.path === "/me" && route.methods.get
  ).route.stack.at(-1).handle;

  function registrationFor(index) {
    return {
      event: {
        _id: "event-" + index,
        title: "Event " + index,
        category: "hackathon",
        status: "published",
        eventStart: new Date("2026-12-01T09:00:00.000Z"),
      },
    };
  }

  async function fetchMe(t, { distinctEventIds, previewRegistrations }) {
    const seen = {};
    t.mock.method(Registration, "distinct", async (field, filter) => {
      seen.distinctField = field;
      seen.distinctFilter = filter;
      return distinctEventIds;
    });
    t.mock.method(Registration, "find", (filter) => {
      seen.findFilter = filter;
      const chain = {
        populate: () => chain,
        sort: () => chain,
        limit: async (count) => {
          seen.previewLimit = count;
          return previewRegistrations.slice(0, count);
        },
      };
      return chain;
    });

    const result = {};
    const res = {
      status(code) {
        result.status = code;
        return this;
      },
      json(body) {
        result.body = body;
      },
    };
    const req = {
      user: {
        _id: "user-1",
        name: "Participant",
        email: "Participant@Example.com",
        role: "participant",
        skills: [],
        domainInterests: [],
      },
    };
    await meHandler(req, res, (err) => {
      result.error = err;
    });
    assert.strictEqual(result.error, undefined);
    return { result, seen };
  }

  test("eventsCount is the full distinct total, not capped at the 5-item preview", async (t) => {
    const preview = [1, 2, 3, 4, 5].map(registrationFor);
    const { result, seen } = await fetchMe(t, {
      distinctEventIds: ["event-1", "event-2", "event-3", "event-4", "event-5", "event-6", "event-7"],
      previewRegistrations: preview,
    });

    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.body.user.eventsCount, 7);
    assert.strictEqual(result.body.user.enrolledEvents.length, 5);
    assert.strictEqual(seen.previewLimit, 5);
    assert.strictEqual(seen.distinctField, "event");
  });

  test("count and preview include accepted team memberships", async (t) => {
    const { seen } = await fetchMe(t, {
      distinctEventIds: ["event-team"],
      previewRegistrations: [registrationFor("team")],
    });

    for (const filter of [seen.distinctFilter, seen.findFilter]) {
      assert.strictEqual(filter.status, "registered");
      assert.deepStrictEqual(filter.$or[0], { participant: "user-1" });
      const elemMatch = filter.$or[1].teamMembers.$elemMatch;
      assert.strictEqual(elemMatch.status, "accepted");
      assert.deepStrictEqual(elemMatch.$or, [
        { user: "user-1" },
        { email: "participant@example.com" },
      ]);
    }
  });

  test("preview de-duplicates the same event reached via two registrations", async (t) => {
    const { result } = await fetchMe(t, {
      distinctEventIds: ["event-1", "event-2"],
      previewRegistrations: [registrationFor(1), registrationFor(1), registrationFor(2)],
    });

    assert.strictEqual(result.body.user.eventsCount, 2);
    assert.deepStrictEqual(
      result.body.user.enrolledEvents.map((event) => event.id),
      ["event-1", "event-2"]
    );
  });
});
