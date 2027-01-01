import test from "node:test";
import assert from "node:assert/strict";
import {
  canManageCommunityChannels,
  canPostInChannel,
  isDefaultChannel,
  slugifyChannelId,
  validateChannelForm,
  partitionChannels,
  resolveActiveChannelId,
  applyChannelsUpdate,
} from "../src/utils/communityChannels.js";

test("canManageCommunityChannels permits admins, organizers, and moderators only", () => {
  assert.equal(canManageCommunityChannels({ userRole: "admin" }), true);
  assert.equal(canManageCommunityChannels({ communityRole: "organizer" }), true);
  assert.equal(canManageCommunityChannels({ communityRole: "moderator" }), true);
  assert.equal(canManageCommunityChannels({ isOrganizer: true }), true);
  assert.equal(
    canManageCommunityChannels({ userRole: "participant", communityRole: "member" }),
    false
  );
});

test("isDefaultChannel protects both flagged defaults and legacy default IDs", () => {
  assert.equal(isDefaultChannel({ id: "general" }), true);
  assert.equal(isDefaultChannel({ id: "announcements" }), true);
  assert.equal(isDefaultChannel({ id: "custom-track", isDefault: true }), true);
  assert.equal(isDefaultChannel({ id: "custom-track", isDefault: false }), false);
});

test("canPostInChannel enforces archived read-only and announcement permissions", () => {
  assert.equal(
    canPostInChannel({ id: "general", type: "text", isArchived: false }, false),
    true
  );
  assert.equal(
    canPostInChannel({ id: "announcements", type: "announcement", isArchived: false }, false),
    false
  );
  assert.equal(
    canPostInChannel({ id: "announcements", type: "announcement", isArchived: false }, true),
    true
  );
  assert.equal(
    canPostInChannel({ id: "mentoring", type: "text", isArchived: true }, true),
    false
  );
});

test("validateChannelForm validates bounds, slugification, and duplicate IDs", () => {
  const existing = [{ id: "mentoring", name: "Mentoring" }];

  assert.equal(slugifyChannelId("  Track A: AI!  "), "track-a-ai");

  const empty = validateChannelForm({ name: "   " }, existing);
  assert.equal(empty.valid, false);

  const dup = validateChannelForm(
    { name: "Mentoring", id: "mentoring", type: "text" },
    existing
  );
  assert.equal(dup.valid, false);
  assert.match(dup.error, /already exists/);

  const validCreate = validateChannelForm(
    { name: "Mentor Hours", type: "announcement", description: "Daily Q&A" },
    existing
  );
  assert.equal(validCreate.valid, true);
  assert.equal(validCreate.data.id, "mentor-hours");
  assert.equal(validCreate.data.type, "announcement");

  const validEdit = validateChannelForm(
    { name: "Updated Name", type: "text", description: "", isEdit: true },
    existing
  );
  assert.equal(validEdit.valid, true);
  assert.equal(validEdit.data.id, undefined);
});

test("partitionChannels, resolveActiveChannelId, and applyChannelsUpdate handle live channel updates", () => {
  const channels = [
    { id: "general", name: "general", isArchived: false },
    { id: "mentoring", name: "Mentoring", isArchived: true },
  ];

  const { activeChannels, archivedChannels } = partitionChannels(channels);
  assert.equal(activeChannels.length, 1);
  assert.equal(archivedChannels.length, 1);

  // Keeps archived channel selected so user can view historical messages
  assert.equal(resolveActiveChannelId(channels, "mentoring"), "mentoring");
  // Falls back when current channel is missing
  assert.equal(resolveActiveChannelId(channels, "deleted-id"), "general");

  const updated = applyChannelsUpdate({ _id: "c1", channels: [] }, channels);
  assert.equal(updated.channels.length, 2);
});
