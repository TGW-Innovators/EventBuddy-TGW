const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const User = require("../models/User");
const eventsRouter = require("../routes/events");

const { ACTIVE_REGISTRATION_STATUSES, joinedEventRegistrationFilter } = eventsRouter;
const getRecommended = eventsRouter.stack.find(
  ({ route }) => route?.path === "/recommended" && route.methods.get
).route.stack.at(-1).handle;

const user = { _id: "user-1", email: "Member@Example.test", role: "participant" };

describe("Event recommendation exclusion (#178)", () => {
  test("only pending, registered and waitlisted registrations count as active", () => {
    assert.deepEqual(ACTIVE_REGISTRATION_STATUSES, ["pending", "registered", "waitlisted"]);
    assert.ok(!ACTIVE_REGISTRATION_STATUSES.includes("cancelled"));
  });

  test("the filter covers active leader registrations and accepted team memberships", () => {
    assert.deepEqual(joinedEventRegistrationFilter(user), {
      status: { $in: ["pending", "registered", "waitlisted"] },
      $or: [
        { participant: "user-1" },
        {
          teamMembers: {
            $elemMatch: {
              status: "accepted",
              $or: [{ user: "user-1" }, { email: "member@example.test" }],
            },
          },
        },
      ],
    });
  });

  test("users without an email are matched by participant and team-member user id only", () => {
    const filter = joinedEventRegistrationFilter({ _id: "user-2" });
    assert.deepEqual(filter.$or[1].teamMembers.$elemMatch.$or, [{ user: "user-2" }]);
  });

  test("the route excludes only events the user has joined", async (t) => {
    t.mock.method(User, "findById", async () => ({ skills: ["ai"] }));
    const distinct = t.mock.method(Registration, "distinct", async () => ["joined-event"]);
    const find = t.mock.method(Event, "find", () => ({
      populate: () => ({
        limit: async () => [
          { toObject: () => ({ _id: "open-event", title: "AI Hack", description: "", category: "" }) },
        ],
      }),
    }));

    const result = {};
    const res = {
      status(code) {
        result.status = code;
        return this;
      },
      json(data) {
        result.data = data;
      },
    };
    await getRecommended({ user }, res, (error) => {
      result.error = error;
    });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 200);
    assert.equal(distinct.mock.calls[0].arguments[0], "event");
    assert.deepEqual(distinct.mock.calls[0].arguments[1], joinedEventRegistrationFilter(user));
    assert.deepEqual(find.mock.calls[0].arguments[0]._id, { $nin: ["joined-event"] });
    assert.deepEqual(result.data.events.map((event) => event._id), ["open-event"]);
  });
});
