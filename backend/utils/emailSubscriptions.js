const { createHash, createHmac } = require("node:crypto");
const jwt = require("jsonwebtoken");
const { sanitizeEmailUrl } = require("./emailSanitizer");

const unsubscribeAudience = "eventbuddy:email-unsubscribe";

function addressDigest(email) {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

function signingKey() {
  if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is required for unsubscribe links");
  // Do not sign an unsubscribe token with the key the login middleware accepts.
  return createHmac("sha256", process.env.JWT_SECRET).update(unsubscribeAudience).digest();
}

function createUnsubscribeUrl(digest) {
  const base = sanitizeEmailUrl(
    process.env.CLIENT_URL || process.env.FRONTEND_URL || "http://localhost:5173",
    "http://localhost:5173"
  );
  const url = new URL("/unsubscribe", base);
  url.searchParams.set("token", jwt.sign({}, signingKey(), {
    algorithm: "HS256",
    audience: unsubscribeAudience,
    subject: digest,
    expiresIn: "30d",
  }));
  return url.href;
}

function readUnsubscribeToken(token) {
  const payload = jwt.verify(token, signingKey(), {
    algorithms: ["HS256"],
    audience: unsubscribeAudience,
  });
  if (typeof payload.exp !== "number" || typeof payload.sub !== "string" || !/^[0-9a-f]{64}$/.test(payload.sub)) {
    throw new jwt.JsonWebTokenError("invalid unsubscribe claims");
  }
  return payload.sub;
}

module.exports = { addressDigest, createUnsubscribeUrl, readUnsubscribeToken };
