import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_WAITLIST, loadNextWaitlistPage, WAITLIST_PAGE_SIZE } from "../src/utils/waitlistPages.js";

// Answers like the waitlist endpoint, for a queue the tests can change between requests.
function waitlistApi(length) {
  const api = {
    queue: Array.from({ length }, (_, index) => ({ _id: `r${index + 1}` })),
    pages: [],
    get: async (url, { params: { page, limit } }) => {
      api.pages.push(page);
      const skip = (page - 1) * limit;
      return { data: {
        success: true,
        waitlist: api.queue.slice(skip, skip + limit)
          .map((entry, index) => ({ ...entry, queuePosition: skip + index + 1 })),
        totalCount: api.queue.length,
        hasMore: page * limit < api.queue.length,
      } };
    },
  };
  return api;
}

async function loadPages(api, count) {
  let loaded = EMPTY_WAITLIST;
  for (let page = 1; page <= count; page++) loaded = await loadNextWaitlistPage(api, "event", loaded);
  api.pages = [];
  return loaded;
}

const ids = (entries) => entries.map((entry) => entry._id);

function assertMatchesQueue(loaded, api, length) {
  assert.deepEqual(ids(loaded.entries), ids(api.queue.slice(0, length)));
  assert.deepEqual(loaded.entries.map((entry) => entry.queuePosition), loaded.entries.map((_, index) => index + 1));
  assert.equal(loaded.totalCount, api.queue.length);
}

test("an empty waitlist and a single page take one request", async () => {
  for (const length of [0, WAITLIST_PAGE_SIZE]) {
    const api = waitlistApi(length);
    const loaded = await loadNextWaitlistPage(api, "event", EMPTY_WAITLIST);
    assertMatchesQueue(loaded, api, length);
    assert.equal(loaded.hasMore, false);
    assert.deepEqual(api.pages, [1]);
  }
});

test("pages are added in queue order until everyone is loaded", async () => {
  const api = waitlistApi(45);
  let loaded = EMPTY_WAITLIST;
  for (const [length, hasMore] of [[20, true], [40, true], [45, false]]) {
    loaded = await loadNextWaitlistPage(api, "event", loaded);
    assertMatchesQueue(loaded, api, length);
    assert.equal(loaded.hasMore, hasMore);
  }
});

test("every request is bounded and carries the abort signal", async () => {
  const { signal } = new AbortController();
  const api = waitlistApi(45);
  const loaded = await loadPages(api, 1);

  const { get } = api;
  api.get = (url, options) => {
    assert.equal(url, "/registrations/event/event/waitlist");
    assert.equal(options.params.limit, 20);
    assert.equal(options.signal, signal);
    return get(url, options);
  };
  await loadNextWaitlistPage(api, "event", loaded, signal);
  assert.deepEqual(api.pages, [2, 1, 2]);
});

test("nobody is skipped when someone ahead leaves, even if the total stays the same", async () => {
  const api = waitlistApi(65);
  const loaded = await loadPages(api, 2);

  api.queue.splice(2, 1);
  api.queue.push({ _id: "newcomer" });

  assertMatchesQueue(await loadNextWaitlistPage(api, "event", loaded), api, 60);
});

test("only the pages behind a change are read again", async () => {
  const api = waitlistApi(100);
  const loaded = await loadPages(api, 4);

  api.queue.splice(64, 1);

  assertMatchesQueue(await loadNextWaitlistPage(api, "event", loaded), api, 99);
  assert.deepEqual(api.pages, [5, 4, 3, 5]);
});

test("someone joining at the end does not reload the earlier pages", async () => {
  const api = waitlistApi(65);
  const loaded = await loadPages(api, 2);

  api.queue.push({ _id: "newcomer" });

  assertMatchesQueue(await loadNextWaitlistPage(api, "event", loaded), api, 60);
  assert.deepEqual(api.pages, [3, 2, 3]);
});

test("someone who leaves and joins again is listed once, at the new place", async () => {
  const api = waitlistApi(25);
  const loaded = await loadPages(api, 1);

  api.queue.push(...api.queue.splice(4, 1));

  assertMatchesQueue(await loadNextWaitlistPage(api, "event", loaded), api, 25);
});

test("a page that changed inside but ends with the same entry is read again", async () => {
  const api = waitlistApi(21);
  const loaded = await loadPages(api, 1);

  // r21 leaves, r5 and r20 leave and join again, so r20 is number 20 once more.
  api.queue = [
    ...api.queue.filter((entry) => !["r5", "r20", "r21"].includes(entry._id)),
    { _id: "r5" },
    { _id: "r20" },
    { _id: "newcomer" },
  ];

  assertMatchesQueue(await loadNextWaitlistPage(api, "event", loaded), api, 21);
});

test("a page with the same people is read again if they left and joined again", async () => {
  const api = waitlistApi(45);
  const loaded = await loadPages(api, 2);

  // Everyone behind r20 joins again after the newcomer, so only page 1 looks different.
  api.queue = [
    ...api.queue.slice(1, 20),
    { _id: "newcomer" },
    ...api.queue.slice(20).map((entry) => ({ ...entry, waitlistedAt: "later" })),
  ];

  assertMatchesQueue(await loadNextWaitlistPage(api, "event", loaded), api, 45);
});

test("entries that left are dropped when the queue gets shorter than the loaded pages", async () => {
  const api = waitlistApi(45);
  const loaded = await loadPages(api, 2);

  api.queue = api.queue.slice(0, 40).filter((entry) => entry._id !== "r3");

  const shorter = await loadNextWaitlistPage(api, "event", loaded);
  assertMatchesQueue(shorter, api, 39);
  assert.equal(shorter.hasMore, false);
});

test("a queue that never rests ends the load, and the next one repairs the list", async () => {
  const api = waitlistApi(45);
  let loaded = await loadPages(api, 1);

  const { get } = api;
  api.get = async (url, options) => {
    const response = await get(url, options);
    if (options.params.page === 2) api.queue.shift();
    return response;
  };

  loaded = await loadNextWaitlistPage(api, "event", loaded);
  assert.deepEqual(api.pages, [2, 1, 2, 1, 2, 1, 2, 1]);
  assert.deepEqual(ids(loaded.entries), ids(api.queue.slice(0, 39)));
  assert.equal(loaded.hasMore, true);

  api.get = get;
  loaded = await loadNextWaitlistPage(api, "event", loaded);
  assertMatchesQueue(loaded, api, 41);
  assert.equal(loaded.hasMore, false);
});

// The queue changes after the new page is read and before the loaded ones are read again.
function changeAfterPage(api, page, change) {
  const { get } = api;
  api.get = async (url, options) => {
    const response = await get(url, options);
    if (options.params.page === page) {
      change(api.queue);
      api.get = get;
    }
    return response;
  };
}

for (const [what, change, length] of [
  ["leaves the new page", (queue) => queue.splice(22, 1), 24],
  ["leaves the new page and someone else joins", (queue) => { queue.splice(22, 1); queue.push({ _id: "newcomer" }); }, 25],
  ["leaves an earlier page", (queue) => queue.shift(), 24],
  ["leaves an earlier page and joins again", (queue) => queue.push(...queue.splice(4, 1)), 25],
]) {
  test(`the list is right when someone ${what} during the requests`, async () => {
    const api = waitlistApi(25);
    const loaded = await loadPages(api, 1);
    changeAfterPage(api, 2, change);

    const next = await loadNextWaitlistPage(api, "event", loaded);
    assert.equal(next.totalCount, length);
    assertMatchesQueue(next, api, length);
    assert.equal(next.hasMore, false);
    assert.deepEqual(api.pages, [2, 1, 2, 1, 2]);
  });
}

test("someone who joins during the requests does not start another round", async () => {
  const api = waitlistApi(25);
  const loaded = await loadPages(api, 1);
  changeAfterPage(api, 2, (queue) => queue.push({ _id: "newcomer" }));

  assertMatchesQueue(await loadNextWaitlistPage(api, "event", loaded), api, 26);
  assert.deepEqual(api.pages, [2, 1, 2]);
});

test("a new page that is empty by now does not count as loaded", async () => {
  const api = waitlistApi(45);
  const loaded = await loadPages(api, 2);
  api.queue.length = 40;
  changeAfterPage(api, 3, (queue) => queue.splice(30, 1));

  const next = await loadNextWaitlistPage(api, "event", loaded);
  assertMatchesQueue(next, api, 39);
  assert.equal(next.pages.length, 2);
  assert.equal(next.hasMore, false);
});

test("a failed page leaves the loaded entries alone and can be tried again", async () => {
  const api = waitlistApi(45);
  const loaded = await loadPages(api, 1);
  const before = structuredClone(loaded);

  const { get } = api;
  api.get = async () => { throw new Error("offline"); };
  await assert.rejects(loadNextWaitlistPage(api, "event", loaded), /offline/);
  assert.deepEqual(loaded, before);

  api.get = get;
  assertMatchesQueue(await loadNextWaitlistPage(api, "event", loaded), api, 40);
});

test("an unsuccessful response is an error and not an empty waitlist", async () => {
  for (const data of [undefined, { success: false }, { success: true }, { success: true, waitlist: [] }]) {
    const api = { get: async () => ({ data }) };
    await assert.rejects(loadNextWaitlistPage(api, "event", EMPTY_WAITLIST), /Invalid waitlist response/);
  }
});

test("a page that arrives after switching to another event is dropped", async () => {
  const controller = new AbortController();
  const request = loadNextWaitlistPage(waitlistApi(45), "event", EMPTY_WAITLIST, controller.signal);
  controller.abort();
  await assert.rejects(request, { name: "AbortError" });
});
