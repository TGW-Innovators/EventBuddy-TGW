import { test } from "node:test";
import assert from "node:assert/strict";
import api from "../src/services/api.js";
import { schedulingService } from "../src/services/schedulingService.js";
import {
  HOLD_STATUS_META,
  buildIsoWithOffset,
  classifySchedulingError,
  formatDuration,
  formatInstantForOffset,
  formatReservationWindow,
  parseOffsetMinutes,
  parseResourceList,
  parseTimezoneAwareDateTime,
  validateBookingInput,
} from "../src/utils/scheduling.js";

const SAMPLE_EVENT = {
  _id: "evt-1",
  status: "published",
  eventStart: "2026-12-30T04:00:00.000Z",
  eventEnd: "2026-12-31T18:00:00.000Z",
};

function withAdapter(adapter, fn) {
  const originalAdapter = api.defaults.adapter;
  const hadLocalStorage = "localStorage" in globalThis;
  const originalLocalStorage = globalThis.localStorage;
  api.defaults.adapter = adapter;
  globalThis.localStorage = { getItem: () => null, removeItem: () => {} };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      api.defaults.adapter = originalAdapter;
      if (hadLocalStorage) {
        globalThis.localStorage = originalLocalStorage;
      } else {
        delete globalThis.localStorage;
      }
    });
}

test("parseOffsetMinutes accepts valid UTC offsets and rejects invalid or out-of-range offsets", () => {
  assert.equal(parseOffsetMinutes("Z"), 0);
  assert.equal(parseOffsetMinutes("+00:00"), 0);
  assert.equal(parseOffsetMinutes("+05:30"), 330);
  assert.equal(parseOffsetMinutes("-04:00"), -240);
  assert.equal(parseOffsetMinutes("-12:00"), -720);
  assert.equal(parseOffsetMinutes("+14:00"), 840);

  assert.equal(parseOffsetMinutes(""), null);
  assert.equal(parseOffsetMinutes("+0530"), null);
  assert.equal(parseOffsetMinutes("IST"), null);
  assert.equal(parseOffsetMinutes("-13:00"), null);
  assert.equal(parseOffsetMinutes("+14:30"), null);
  assert.equal(parseOffsetMinutes("+05:60"), null);
});

test("buildIsoWithOffset and parseTimezoneAwareDateTime require explicit timezone offsets and valid calendar dates", () => {
  const ok = buildIsoWithOffset("2026-12-30T10:00", "+05:30");
  assert.equal(ok.iso, "2026-12-30T10:00:00+05:30");
  assert.equal(ok.date.toISOString(), "2026-12-30T04:30:00.000Z");

  assert.ok(buildIsoWithOffset("2026-12-30T10:00", "").error);
  assert.ok(buildIsoWithOffset("2026-12-30T10:00", "UTC").error);
  assert.ok(buildIsoWithOffset("2026-02-30T10:00", "Z").error);

  assert.ok(parseTimezoneAwareDateTime("2026-12-30T10:00:00").error);
  assert.equal(
    parseTimezoneAwareDateTime("2026-12-30T10:00:00-05:00").date.toISOString(),
    "2026-12-30T15:00:00.000Z"
  );
});

test("formatInstantForOffset round-trips instants cleanly without browser timezone drift", () => {
  assert.equal(
    formatInstantForOffset("2026-12-30T04:30:00.000Z", "+05:30"),
    "2026-12-30T10:00"
  );
  assert.equal(
    formatInstantForOffset("2026-12-30T04:30:00.000Z", "-05:00"),
    "2026-12-29T23:30"
  );
  assert.equal(
    formatReservationWindow(
      "2026-12-30T04:30:00.000Z",
      "2026-12-30T06:00:00.000Z",
      "+05:30"
    ),
    "Dec 30, 2026, 10:00 – 11:30 (UTC+05:30)"
  );
  assert.equal(
    formatDuration("2026-12-30T04:30:00.000Z", "2026-12-30T06:00:00.000Z"),
    "1h 30m"
  );
});

test("parseResourceList trims, splits on commas/newlines, and deduplicates case-insensitively", () => {
  assert.deepEqual(
    parseResourceList(" Main  Hall, main hall\nProjector-1 , , projector-1 "),
    ["Main Hall", "Projector-1"]
  );
});

test("validateBookingInput accepts valid timezone-aware input and emits strict payload keys", () => {
  const result = validateBookingInput(
    {
      venue: "Main Auditorium",
      timezoneOffset: "+05:30",
      start: "2026-12-30T10:00",
      end: "2026-12-30T12:00",
      speakers: "Dr. Rao, dr. rao, Alex",
      resources: "projector-1\nmic-a",
      alternativeVenues: "Hall B",
    },
    SAMPLE_EVENT
  );

  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, {});
  assert.deepEqual(Object.keys(result.payload).sort(), [
    "alternativeVenues",
    "end",
    "resources",
    "speakers",
    "start",
    "venue",
  ]);
  assert.deepEqual(result.payload, {
    start: "2026-12-30T10:00:00+05:30",
    end: "2026-12-30T12:00:00+05:30",
    venue: "Main Auditorium",
    speakers: ["Dr. Rao", "Alex"],
    resources: ["projector-1", "mic-a"],
    alternativeVenues: ["Hall B"],
  });
});

test("validateBookingInput rejects missing timezone, invalid durations, outside window, inactive event, and over-limit lists", () => {
  const missingTz = validateBookingInput(
    {
      venue: "Hall A",
      timezoneOffset: "",
      start: "2026-12-30T10:00",
      end: "2026-12-30T11:00",
    },
    SAMPLE_EVENT
  );
  assert.equal(missingTz.valid, false);
  assert.ok(missingTz.errors.timezoneOffset);

  const missingVenue = validateBookingInput(
    {
      venue: "   ",
      timezoneOffset: "Z",
      start: "2026-12-30T10:00",
      end: "2026-12-30T11:00",
    },
    SAMPLE_EVENT
  );
  assert.equal(missingVenue.valid, false);
  assert.ok(missingVenue.errors.venue);

  const reversed = validateBookingInput(
    {
      venue: "Hall A",
      timezoneOffset: "Z",
      start: "2026-12-30T12:00",
      end: "2026-12-30T11:00",
    },
    SAMPLE_EVENT
  );
  assert.equal(reversed.valid, false);
  assert.ok(reversed.errors.end);

  const tooLong = validateBookingInput(
    {
      venue: "Hall A",
      timezoneOffset: "Z",
      start: "2026-12-30T05:00",
      end: "2026-12-31T06:00",
    },
    SAMPLE_EVENT
  );
  assert.equal(tooLong.valid, false);
  assert.match(tooLong.errors.end, /24 hours/);

  const outsideWindow = validateBookingInput(
    {
      venue: "Hall A",
      timezoneOffset: "Z",
      start: "2026-12-30T03:00",
      end: "2026-12-31T19:00",
    },
    SAMPLE_EVENT
  );
  assert.equal(outsideWindow.valid, false);
  assert.ok(outsideWindow.errors.start);
  assert.ok(outsideWindow.errors.end);

  const cancelledEvent = validateBookingInput(
    {
      venue: "Hall A",
      timezoneOffset: "Z",
      start: "2026-12-30T10:00",
      end: "2026-12-30T11:00",
    },
    { ...SAMPLE_EVENT, status: "cancelled" }
  );
  assert.equal(cancelledEvent.valid, false);
  assert.match(cancelledEvent.errors.form, /cancelled/);

  const tooManyAltVenues = validateBookingInput(
    {
      venue: "Hall A",
      timezoneOffset: "Z",
      start: "2026-12-30T10:00",
      end: "2026-12-30T11:00",
      alternativeVenues: Array.from({ length: 11 }, (_, i) => `room-${i}`).join(","),
    },
    SAMPLE_EVENT
  );
  assert.equal(tooManyAltVenues.valid, false);
  assert.ok(tooManyAltVenues.errors.alternativeVenues);
});

test("HOLD_STATUS_META clearly distinguishes confirmed holds from advisory suggestions", () => {
  assert.match(HOLD_STATUS_META.confirmed.label, /Confirmed Hold/i);
  assert.match(HOLD_STATUS_META.advisory.label, /Advisory/i);
  assert.match(HOLD_STATUS_META.advisory.label, /Not Held/i);
  assert.match(HOLD_STATUS_META.advisory.description, /revalidated atomically/i);
});

test("classifySchedulingError categorizes conflict, validation, forbidden, unauthorized, and not-found responses", () => {
  const conflict = classifySchedulingError({
    response: {
      status: 409,
      data: {
        message: "Resource unavailable",
        alternatives: [
          {
            venue: "hall b",
            start: "2026-12-30T05:00:00.000Z",
            end: "2026-12-30T06:00:00.000Z",
          },
          { invalid: true },
        ],
      },
    },
  });
  assert.equal(conflict.kind, "conflict");
  assert.equal(conflict.alternatives.length, 1);
  assert.equal(conflict.alternatives[0].venue, "hall b");

  const validation = classifySchedulingError({
    response: { status: 400, data: { message: "Booking outside active event window" } },
  });
  assert.equal(validation.kind, "validation");
  assert.equal(validation.message, "Booking outside active event window");

  const forbidden = classifySchedulingError({
    response: { status: 403, data: { message: "Forbidden" } },
  });
  assert.equal(forbidden.kind, "forbidden");
  assert.match(forbidden.message, /permission/i);

  const unauthorized = classifySchedulingError({
    response: { status: 401, data: { message: "Unauthorized" } },
  });
  assert.equal(unauthorized.kind, "unauthorized");

  const notFound = classifySchedulingError({
    response: { status: 404, data: { message: "Reservation not found" } },
  });
  assert.equal(notFound.kind, "not_found");
});

test("schedulingService handles list, create, release success with handleErrorLocally enabled", async () => {
  const calls = [];
  const sampleReservation = {
    _id: "res-1",
    venue: "main hall",
    start: "2026-12-30T05:00:00.000Z",
    end: "2026-12-30T06:00:00.000Z",
    speakers: ["dr. rao"],
    resources: ["projector-1"],
  };

  await withAdapter(async (config) => {
    calls.push({
      method: config.method,
      url: config.url,
      handleErrorLocally: config.handleErrorLocally,
      data: config.data ? JSON.parse(config.data) : undefined,
    });
    if (config.method === "get") {
      return { config, status: 200, headers: {}, data: { success: true, reservations: [sampleReservation] } };
    }
    if (config.method === "post") {
      return { config, status: 201, headers: {}, data: { success: true, reservation: sampleReservation } };
    }
    if (config.method === "delete") {
      return { config, status: 200, headers: {}, data: { success: true } };
    }
  }, async () => {
    const listed = await schedulingService.listReservations("evt-1");
    assert.equal(listed.ok, true);
    assert.deepEqual(listed.reservations, [sampleReservation]);

    const payload = {
      start: "2026-12-30T05:00:00Z",
      end: "2026-12-30T06:00:00Z",
      venue: "main hall",
      speakers: ["dr. rao"],
      resources: ["projector-1"],
      alternativeVenues: [],
    };
    const created = await schedulingService.createReservation("evt-1", payload);
    assert.equal(created.ok, true);
    assert.deepEqual(created.reservation, sampleReservation);

    const released = await schedulingService.releaseReservation("evt-1", "res-1");
    assert.equal(released.ok, true);
  });

  assert.deepEqual(calls, [
    { method: "get", url: "/scheduling/event/evt-1", handleErrorLocally: true, data: undefined },
    {
      method: "post",
      url: "/scheduling/event/evt-1",
      handleErrorLocally: true,
      data: {
        start: "2026-12-30T05:00:00Z",
        end: "2026-12-30T06:00:00Z",
        venue: "main hall",
        speakers: ["dr. rao"],
        resources: ["projector-1"],
        alternativeVenues: [],
      },
    },
    { method: "delete", url: "/scheduling/event/evt-1/res-1", handleErrorLocally: true, data: undefined },
  ]);
});

test("schedulingService returns structured conflict (409), validation (400), and permission (403) failures", async () => {
  await withAdapter(async (config) => {
    const makeError = (status, data) => {
      const err = new Error(`Request failed with status code ${status}`);
      err.response = { status, data };
      err.config = config;
      return Promise.reject(err);
    };
    if (config.method === "post") {
      return makeError(409, {
        success: false,
        message: "Resource unavailable",
        alternatives: [
          {
            venue: "hall b",
            start: "2026-12-30T06:00:00.000Z",
            end: "2026-12-30T07:00:00.000Z",
          },
        ],
      });
    }
    if (config.method === "get") {
      return makeError(403, { success: false, message: "Forbidden" });
    }
    if (config.method === "delete") {
      return makeError(400, { success: false, message: "Invalid reservation ID" });
    }
  }, async () => {
    const conflict = await schedulingService.createReservation("evt-1", {});
    assert.equal(conflict.ok, false);
    assert.equal(conflict.error.kind, "conflict");
    assert.equal(conflict.error.alternatives.length, 1);

    const forbidden = await schedulingService.listReservations("evt-1");
    assert.equal(forbidden.ok, false);
    assert.equal(forbidden.error.kind, "forbidden");

    const invalid = await schedulingService.releaseReservation("evt-1", "bad-id");
    assert.equal(invalid.ok, false);
    assert.equal(invalid.error.kind, "validation");
  });
});
