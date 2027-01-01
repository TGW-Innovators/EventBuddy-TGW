export const WAITLIST_PAGE_SIZE = 20;
export const EMPTY_WAITLIST = { pages: [], entries: [], totalCount: 0, hasMore: false };

// How often a load checks the last page again before it shows what it has.
const MAX_LAST_PAGE_CHECKS = 3;

async function fetchWaitlistPage(api, eventId, page, signal) {
  const { data } = await api.get(`/registrations/event/${eventId}/waitlist`, {
    params: { page, limit: WAITLIST_PAGE_SIZE },
    signal,
  });
  signal?.throwIfAborted();
  if (!data?.success || !Array.isArray(data.waitlist) || !Number.isInteger(data.totalCount)) {
    throw new Error("Invalid waitlist response");
  }
  return data;
}

// Someone who left and joined again keeps the _id, but has a new waitlistedAt.
function hasNobodyLeft(page, latest) {
  return page.every((entry, index) =>
    entry._id === latest[index]?._id && entry.waitlistedAt === latest[index].waitlistedAt);
}

/**
 * Loads the page after the ones in `loaded` and returns the waitlist with it.
 *
 * Pages are offsets into a queue that keeps moving: when someone is promoted or leaves, everyone
 * behind moves up. People only join at the end, so if everyone on a page is still in the same
 * place, nobody on it or ahead of it has left. The loaded pages are read again, last one first,
 * until that is true for one of them. Someone on the new page may have left in the meantime, so
 * the last page is read once more. If someone did, the loaded pages are checked again too.
 */
export async function loadNextWaitlistPage(api, eventId, loaded, signal) {
  const pages = [...loaded.pages];
  let page = pages.length + 1;
  let latest;
  let settled = false;

  for (let checks = 0; !settled && checks <= MAX_LAST_PAGE_CHECKS;) {
    latest = await fetchWaitlistPage(api, eventId, page, signal);
    const unchanged = page <= pages.length && hasNobodyLeft(pages[page - 1], latest.waitlist);
    pages[page - 1] = latest.waitlist;
    // An empty page says nothing about the ones before it, so it does not count as the last one.
    while (pages.at(-1)?.length === 0) pages.pop();

    if (page > 1 && !unchanged) {
      page -= 1;
    } else if (page < pages.length) {
      page = pages.length;
      checks += 1;
    } else {
      settled = true;
    }
  }

  // If the queue did not come to rest, someone who moved up can be on two pages. The page further
  // up was read last, so its copy is kept.
  const entries = new Map();
  for (const entry of pages.flat()) {
    if (!entries.has(entry._id)) entries.set(entry._id, entry);
  }

  return {
    pages,
    entries: [...entries.values()],
    totalCount: latest.totalCount,
    // The button stays if the queue did not come to rest, so that the next load can repair the list.
    hasMore: !settled || entries.size < latest.totalCount,
  };
}
