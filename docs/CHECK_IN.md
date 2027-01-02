# Organizer Check In

Event day attendance is recorded per participant. A solo registration
contributes its participant, and a team registration contributes every
accepted team member. The team leader is stored as an accepted member, so
the leader is counted exactly once. Pending and declined invitees, and
registrations that are pending, waitlisted, offered or cancelled, cannot be
checked in.

## Who can check attendees in

The event owner, a platform admin, or a check in volunteer explicitly
authorized for that event. Volunteers are managed by the owner or an admin:

- `POST /api/registrations/event/:eventId/check-in/volunteers` with
  `{ "email": "door@example.com", "name": "Door Team" }`
- `DELETE /api/registrations/event/:eventId/check-in/volunteers/:email`

A volunteer can be authorized by email before their first sign in. Volunteer
access covers check in, undo, roster and export for that one event only, and
volunteers cannot change the volunteer list.

Every check in endpoint is rate limited in production, following the same
pattern as the auth and AI generation limiters, with a generous ceiling so a
venue sharing one public IP can still check attendees in.

## Roster and export

- `GET /api/registrations/event/:eventId/check-in/roster`
  - Query: `status` is `all`, `checked-in` or `not-checked-in`, plus the
    usual `page` and `limit` pagination parameters.
  - Each row carries `registrationId` and `attendeeKey`, which identify the
    attendee for check in and undo, plus name, email, registration type,
    team name, attendance status, checked in time and the actor who checked
    the attendee in.
  - The response summary reports total, checked in and not checked in
    attendee counts for the whole event.
- `GET /api/registrations/event/:eventId/check-in/export`
  - Same `status` filter. Returns a CSV attendance record with formula like
    participant text neutralized for spreadsheet safety.

## Check in and undo

- `POST /api/registrations/event/:eventId/check-in` with
  `{ "registrationId": "...", "attendeeKey": "..." }`
  - Records who checked the attendee in and when.
  - Repeated requests are idempotent. The first actor and time are kept,
    including when two requests race, because the update only applies while
    no check in exists for that attendee and eligibility is rechecked in the
    same atomic update.
  - Ineligible attendees return `409`.
- `DELETE /api/registrations/event/:eventId/check-in` with the same body
  - Removes the attendance record. Undoing twice is idempotent.

Roster filtering, sorting, pagination and summary counts run in a MongoDB aggregation. The CSV export streams rows from an aggregation cursor. Neither endpoint loads every registration for the event into memory.
