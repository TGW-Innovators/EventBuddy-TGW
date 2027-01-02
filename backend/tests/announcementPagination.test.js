process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_ANNOUNCEMENT_LIMIT,
  MAX_ANNOUNCEMENT_LIMIT,
  announcementsAfterCursor,
  buildAnnouncementPage,
  decodeAnnouncementCursor,
  encodeAnnouncementCursor,
  parseAnnouncementPageQuery,
} = require("../utils/announcementPagination");

const row = (number, overrides = {}) => ({
  _id: String(number).padStart(24, "0"),
  isPinned: false,
  createdAt: new Date(Date.UTC(2026, 11, 1, 10, number)),
  ...overrides,
});
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

describe("Announcement pagination helpers (#382)", () => {
  test("uses the documented default and accepts limits up to the maximum", () => {
    assert.deepEqual(parseAnnouncementPageQuery(), { limit: DEFAULT_ANNOUNCEMENT_LIMIT, cursor: null });
    assert.deepEqual(parseAnnouncementPageQuery({ limit: "", cursor: "" }), {
      limit: DEFAULT_ANNOUNCEMENT_LIMIT,
      cursor: null,
    });
    assert.equal(parseAnnouncementPageQuery({ limit: "1" }).limit, 1);
    assert.equal(
      parseAnnouncementPageQuery({ limit: String(MAX_ANNOUNCEMENT_LIMIT) }).limit,
      MAX_ANNOUNCEMENT_LIMIT
    );
  });

  test("rejects invalid limits", () => {
    for (const limit of ["0", "-1", "1.5", "ten", "1e1", String(MAX_ANNOUNCEMENT_LIMIT + 1), ["5", "6"], { $gt: "1" }]) {
      assert.ok(parseAnnouncementPageQuery({ limit }).error, `limit ${JSON.stringify(limit)}`);
    }
  });

  test("a cursor survives a round trip", () => {
    for (const isPinned of [true, false]) {
      const source = row(7, { isPinned });
      assert.deepEqual(decodeAnnouncementCursor(encodeAnnouncementCursor(source)), {
        pinned: isPinned,
        createdAt: source.createdAt,
        id: source._id,
      });
    }
  });

  test("rejects malformed and tampered cursors", () => {
    const valid = { pinned: false, createdAt: "2026-12-01T10:00:00.000Z", id: "a".repeat(24) };
    assert.ok(decodeAnnouncementCursor(encode(valid)));

    const invalid = [
      "not a cursor",
      "abc",
      "a".repeat(300),
      ["a", "b"],
      { $gt: "" },
      encode(null),
      encode([]),
      encode({ ...valid, pinned: "true" }),
      encode({ ...valid, createdAt: "yesterday" }),
      encode({ ...valid, createdAt: "2026-12-01" }),
      encode({ ...valid, createdAt: { $gt: "" } }),
      encode({ ...valid, id: "123" }),
      encode({ ...valid, id: { $gt: "" } }),
    ];
    for (const cursor of invalid) {
      assert.equal(parseAnnouncementPageQuery({ cursor }).error, "Invalid pagination cursor.");
    }
  });

  test("only reports a next page when more rows exist", () => {
    assert.deepEqual(buildAnnouncementPage([], 2), {
      announcements: [],
      pagination: { limit: 2, hasMore: false, nextCursor: null },
    });

    const exact = buildAnnouncementPage([row(2), row(1)], 2);
    assert.equal(exact.announcements.length, 2);
    assert.deepEqual(exact.pagination, { limit: 2, hasMore: false, nextCursor: null });

    const more = buildAnnouncementPage([row(3), row(2), row(1)], 2);
    assert.deepEqual(more.announcements, [row(3), row(2)]);
    assert.equal(more.pagination.hasMore, true);
    assert.equal(decodeAnnouncementCursor(more.pagination.nextCursor).id, row(2)._id);
  });

  test("a pinned cursor continues into unpinned announcements, an unpinned one never goes back", () => {
    assert.deepEqual(announcementsAfterCursor(null), {});
    const filter = (pinned) =>
      announcementsAfterCursor({ pinned, createdAt: new Date(0), id: "a".repeat(24) }).$or;
    assert.ok(filter(true).some((clause) => Object.keys(clause).length === 1 && clause.isPinned.$ne === true));
    assert.ok(filter(false).every((clause) => clause.isPinned.$ne === true && clause.createdAt !== undefined));
  });
});
