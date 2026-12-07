const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const User = require("../models/User");

// Keep route tests isolated from SMTP configuration and external email delivery.
const emailService = require("../utils/emailService");
emailService.sendOtpEmail = async () => {};

const authRouter = require("../routes/auth");

process.env.JWT_SECRET = "test-secret-key-for-testing-purposes-only-32chars";
process.env.JWT_EXPIRES_IN = "1d";

function getPostHandler(routePath) {
  const routeLayer = authRouter.stack.find(
    (layer) => layer.route && layer.route.path === routePath
  );

  assert.ok(routeLayer, "expected auth route " + routePath + " to be registered");
  const postLayer = routeLayer.route.stack[routeLayer.route.stack.length - 1];
  assert.ok(postLayer, "expected POST handler for " + routePath);
  return postLayer.handle;
}

function createUser({ withPhone = false, attempts = 3, expiredLock = true } = {}) {
  const user = new User({
    name: "OTP Test User",
    email: "otp-test@example.com",
    phone: withPhone ? "+919876543210" : undefined,
    role: "participant",
  });

  const emailOtp = user.generateOtp();
  const mobileOtp = withPhone ? user.generateMobileOtp() : null;

  user.otpAttempts = attempts;
  user.otpLockUntil = expiredLock
    ? new Date(Date.now() - 60 * 1000)
    : null;

  const events = [];
  user.save = async function () {
    events.push("save");
    return this;
  };
  user.generateJwt = () => {
    assert.ok(events.includes("save"), "user must be saved before a JWT is generated");
    events.push("generateJwt");
    return "test.jwt.token";
  };
  user.calculateCompletionPercentage = () => {
    user.profileCompletionPercentage = 75;
    return 75;
  };

  return { user, emailOtp, mobileOtp, events };
}

async function invokeRoute(routePath, payload, user, events) {
  const originalFindById = User.findById;
  User.findById = async () => user;

  const responseEvents = [];
  const response = {
    statusCode: null,
    body: null,
    status(code) {
      assert.ok(events.includes("save"), "successful response must follow persistence");
      this.statusCode = code;
      responseEvents.push("status");
      return this;
    },
    json(body) {
      this.body = body;
      responseEvents.push("json");
      return this;
    },
  };

  let nextError = null;
  try {
    await getPostHandler(routePath)(
      { body: payload },
      response,
      (error) => {
        nextError = error;
      }
    );

    return { response, nextError, responseEvents };
  } finally {
    User.findById = originalFindById;
  }
}

describe("OTP authentication route regressions", () => {
  test("legacy verify-otp clears expired lock state and returns a token", async () => {
    const { user, emailOtp, events } = createUser({
      attempts: 4,
      expiredLock: true,
    });

    const { response, nextError } = await invokeRoute(
      "/verify-otp",
      { userId: user._id.toString(), otp: emailOtp },
      user,
      events
    );

    assert.equal(nextError, null);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.success, true);
    assert.equal(response.body.token, "test.jwt.token");
    assert.equal(user.isVerified, true);
    assert.equal(user.otp, null);
    assert.equal(user.otpExpiry, null);
    assert.equal(user.otpAttempts, 0);
    assert.equal(user.otpLockUntil, null);
    assert.deepEqual(events, ["save", "generateJwt"]);
  });

  test("verify-dual-otp clears email and mobile OTP state before returning a token", async () => {
    const previousSmsSetting = process.env.SMS_ENABLED;
    process.env.SMS_ENABLED = "true";

    try {
      const { user, emailOtp, mobileOtp, events } = createUser({
        withPhone: true,
        attempts: 4,
        expiredLock: true,
      });

      const { response, nextError } = await invokeRoute(
        "/verify-dual-otp",
        {
          userId: user._id.toString(),
          emailOtp,
          mobileOtp,
        },
        user,
        events
      );

      assert.equal(nextError, null);
      assert.equal(response.statusCode, 200);
      assert.equal(response.body.success, true);
      assert.equal(response.body.token, "test.jwt.token");
      assert.equal(response.body.step, 3);
      assert.equal(user.isVerified, true);
      assert.equal(user.isMobileVerified, true);
      assert.equal(user.otp, null);
      assert.equal(user.otpExpiry, null);
      assert.equal(user.mobileOtp, null);
      assert.equal(user.mobileOtpExpiry, null);
      assert.equal(user.otpAttempts, 0);
      assert.equal(user.otpLockUntil, null);
      assert.deepEqual(events, ["save", "generateJwt"]);
    } finally {
      if (previousSmsSetting === undefined) {
        delete process.env.SMS_ENABLED;
      } else {
        process.env.SMS_ENABLED = previousSmsSetting;
      }
    }
  });

  test("legacy verify-otp records an invalid attempt without verifying the account", async () => {
    const { user, events } = createUser({
      attempts: 2,
      expiredLock: true,
    });

    const { nextError } = await invokeRoute(
      "/verify-otp",
      { userId: user._id.toString(), otp: "000000" },
      user,
      events
    );

    assert.ok(nextError);
    assert.equal(nextError.statusCode, 400);
    assert.equal(user.isVerified, false);
    assert.equal(user.otpAttempts, 1);
    assert.equal(user.otpLockUntil, null);
    assert.deepEqual(events, ["save"]);
  });

  test("verify-dual-otp records a failed email or mobile OTP attempt", async () => {
    const previousSmsSetting = process.env.SMS_ENABLED;
    process.env.SMS_ENABLED = "true";

    try {
      const { user, emailOtp, events } = createUser({
        withPhone: true,
        attempts: 1,
        expiredLock: false,
      });

      const { nextError } = await invokeRoute(
        "/verify-dual-otp",
        {
          userId: user._id.toString(),
          emailOtp,
          mobileOtp: "000000",
        },
        user,
        events
      );

      assert.ok(nextError);
      assert.equal(nextError.statusCode, 400);
      assert.equal(user.isVerified, false);
      assert.equal(user.otpAttempts, 2);
      assert.deepEqual(events, ["save"]);
    } finally {
      if (previousSmsSetting === undefined) {
        delete process.env.SMS_ENABLED;
      } else {
        process.env.SMS_ENABLED = previousSmsSetting;
      }
    }
  });

  test("resend-otp clears expired lock state and saves the replacement OTP", async () => {
    const { user, events } = createUser({
      attempts: 4,
      expiredLock: true,
    });

    const { response, nextError } = await invokeRoute(
      "/resend-otp",
      { userId: user._id.toString() },
      user,
      events
    );

    assert.equal(nextError, null);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.success, true);
    assert.equal(user.otpAttempts, 0);
    assert.equal(user.otpLockUntil, null);
    assert.ok(user.otp);
    assert.ok(user.otpExpiry > new Date());
    assert.deepEqual(events, ["save"]);
  });

  test("resend-otp remains blocked while the lockout is active", async () => {
    const { user, events } = createUser({
      attempts: 0,
      expiredLock: false,
    });
    user.otpLockUntil = new Date(Date.now() + 5 * 60 * 1000);

    const { nextError, response } = await invokeRoute(
      "/resend-otp",
      { userId: user._id.toString() },
      user,
      events
    );

    assert.ok(nextError);
    assert.equal(nextError.statusCode, 403);
    assert.equal(response.statusCode, null);
    assert.deepEqual(events, []);
  });
});
