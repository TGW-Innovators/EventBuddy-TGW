import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getPollAvailability } from "../src/utils/pollStatus.js";

describe("getPollAvailability", () => {
  const now = new Date("2026-12-07T00:00:00.000Z");

  it("allows voting on non-expiring open polls", () => {
    assert.deepEqual(
      getPollAvailability({ isClosed: false, expiresAt: null }, now),
      { isExpired: false, isClosed: false, canVote: true }
    );
  });

  it("allows voting on future-expiring open polls", () => {
    assert.deepEqual(
      getPollAvailability({ isClosed: false, expiresAt: "2026-12-08T00:00:00.000Z" }, now),
      { isExpired: false, isClosed: false, canVote: true }
    );
  });

  it("marks past-expiry polls as expired, closed, and non-votable", () => {
    assert.deepEqual(
      getPollAvailability({ isClosed: false, expiresAt: "2026-12-06T23:59:59.000Z" }, now),
      { isExpired: true, isClosed: true, canVote: false }
    );
  });

  it("marks polls at the exact expiry timestamp as expired, closed, and non-votable", () => {
    assert.deepEqual(
      getPollAvailability({ isClosed: false, expiresAt: "2026-12-07T00:00:00.000Z" }, now),
      { isExpired: true, isClosed: true, canVote: false }
    );
  });

  it("marks manually closed polls as closed and non-votable", () => {
    assert.deepEqual(
      getPollAvailability({ isClosed: true, expiresAt: null }, now),
      { isExpired: false, isClosed: true, canVote: false }
    );
  });
});
