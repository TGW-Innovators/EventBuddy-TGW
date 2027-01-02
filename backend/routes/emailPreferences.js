const express = require("express");
const jwt = require("jsonwebtoken");
const EmailOptOut = require("../models/EmailOptOut");
const { readUnsubscribeToken } = require("../utils/emailSubscriptions");

const router = express.Router();

router.post("/unsubscribe", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const token = req.body?.token;
  if (typeof token !== "string" || !token || token.length > 1024) {
    return res.status(400).json({ status: "invalid" });
  }

  let digest;
  try {
    digest = readUnsubscribeToken(token);
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) return res.status(410).json({ status: "expired" });
    if (error instanceof jwt.JsonWebTokenError) return res.status(400).json({ status: "invalid" });
    throw error;
  }

  try {
    const result = await EmailOptOut.updateOne(
      { _id: digest },
      { $setOnInsert: { unsubscribedAt: new Date() } },
      { upsert: true }
    );
    return res.json({ status: result.upsertedCount ? "unsubscribed" : "already_unsubscribed" });
  } catch (error) {
    // Concurrent requests for the same recipient can race on the unique _id.
    if (error.code === 11000) return res.json({ status: "already_unsubscribed" });
    throw error;
  }
});

module.exports = router;
