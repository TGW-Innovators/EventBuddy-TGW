const Registration = require("../models/Registration");
const TeamRequest = require("../models/TeamRequest");
const User = require("../models/User");

const normalizeEmail = (email) => String(email || "").trim().toLowerCase();

function activeRegistrationFilter(event, users) {
  const ids = users.map((user) => user._id);
  const emails = users.map((user) => normalizeEmail(user.email)).filter(Boolean);
  return {
    event,
    status: "registered",
    $or: [
      { participant: { $in: ids } },
      { teamMembers: { $elemMatch: { user: { $in: ids }, status: "accepted" } } },
      ...(emails.length
        ? [{ teamMembers: { $elemMatch: { user: null, email: { $in: emails }, status: "accepted" } } }]
        : []),
    ],
  };
}

async function hasMatchingEligibility(event, user) {
  return Boolean(await Registration.findOne(activeRegistrationFilter(event, [user])));
}

async function eligibleParticipantIds(event, users, session) {
  if (!users.length) return new Set();

  let query = Registration.find(activeRegistrationFilter(event, users))
    .select("participant teamMembers.user teamMembers.email teamMembers.status");
  if (session) query = query.session(session);
  const registrations = await query.lean();

  const eligible = new Set();
  const requestedIds = new Set(users.map((user) => String(user._id)));
  const idsByEmail = new Map(
    users.map((user) => [normalizeEmail(user.email), String(user._id)]).filter(([email]) => email)
  );
  for (const registration of registrations) {
    if (requestedIds.has(String(registration.participant))) {
      eligible.add(String(registration.participant));
    }
    for (const member of registration.teamMembers || []) {
      if (member.status !== "accepted") continue;
      const id = member.user ? String(member.user) : idsByEmail.get(normalizeEmail(member.email));
      if (id && requestedIds.has(id)) eligible.add(id);
    }
  }
  return eligible;
}

async function filterEligibleSeekers(event, seekers) {
  const users = seekers.map((seeker) => seeker.participant).filter((user) => user?._id);
  const eligible = await eligibleParticipantIds(event, users);
  return seekers.filter((seeker) => seeker.participant && eligible.has(String(seeker.participant._id)));
}

async function withdrawIneligibleSeekers(registration, session) {
  const ids = [registration.participant];
  const legacyEmails = [];
  for (const member of registration.teamMembers || []) {
    if (member.status !== "accepted") continue;
    if (member.user) ids.push(member.user);
    else if (member.email) legacyEmails.push(normalizeEmail(member.email));
  }
  const users = await User.find({
    $or: [
      { _id: { $in: ids } },
      ...(legacyEmails.length ? [{ email: { $in: legacyEmails } }] : []),
    ],
  }).select("_id email").session(session).lean();

  const eligible = await eligibleParticipantIds(registration.event, users, session);
  const ineligible = users.filter((user) => !eligible.has(String(user._id))).map((user) => user._id);
  if (ineligible.length) {
    await TeamRequest.updateMany(
      { event: registration.event, participant: { $in: ineligible }, status: "seeking" },
      { $set: { status: "withdrawn" } },
      { session }
    );
  }
}

module.exports = { hasMatchingEligibility, eligibleParticipantIds, filterEligibleSeekers, withdrawIneligibleSeekers };
