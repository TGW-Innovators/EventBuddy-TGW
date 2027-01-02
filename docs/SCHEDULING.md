# Distributed scheduling API

All three endpoints require a bearer token for a verified account. Organizers may manage reservations only for events they own; admins may manage any event. See the [OpenAPI specification](./openapi.yaml) for the request and response schemas.

POST /api/scheduling/event/:eventId accepts start and end ISO timestamps with explicit timezone, venue, optional speakers, resources and alternativeVenues arrays. Resource identifiers are globally shared canonical strings; use consistent identifiers for the same physical room, person or equipment. Bookings must fit the event window and last at most 24 hours.

GET /api/scheduling/event/:eventId lists up to 500 reservations in ascending order of start time, then reservation ID. DELETE /api/scheduling/event/:eventId/:id releases a reservation.

A conflict returns HTTP 409 and up to five advisory alternatives in the next 24 hours, preserving duration and speaker/equipment constraints. Suggestions are not holds; every booking is revalidated atomically. Suggestions may be empty. Each suggestion contains only `venue`, `start`, and `end`; no other event's booking details are returned.

MongoDB replica set or Atlas is required. Persistent resource revision documents are updated in sorted order inside a transaction before checking overlapping reservations. Concurrent transactions sharing a resource contend on the same document and retry through the MongoDB driver. No process-local lock or unsafe standalone fallback is used.

Run unit tests with `cd backend && node --test tests/schedulingEngine.test.js`. To run the opt-in database integration test, set SCHEDULING_TEST_MONGODB_URI to a disposable replica set connection and run `node --test tests/schedulingIntegration.test.js`. The test creates and drops a uniquely named database.

Limitations: resource identity is caller-provided; existing event/round records are not automatically migrated into reservations. Suggestions are deterministic, not LLM-generated. Event lifecycle synchronization and planning-agent UI integration require further work.
