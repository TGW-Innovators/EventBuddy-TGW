const { z } = require("zod");

const DEFAULT_CHANNEL_IDS = new Set([
  "general",
  "announcements",
  "submissions",
  "results",
]);

const CHANNEL_TYPES = ["text", "announcement"];
const CHANNEL_ID_MIN = 2;
const CHANNEL_ID_MAX = 40;
const CHANNEL_NAME_MIN = 1;
const CHANNEL_NAME_MAX = 50;
const CHANNEL_DESCRIPTION_MAX = 200;
const MAX_CHANNELS_PER_COMMUNITY = 50;
const CHANNEL_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MANAGER_ROLES = new Set(["admin", "organizer", "moderator"]);

/**
 * Returns true if the role is authorized to manage community channels or post
 * in announcement-type channels.
 */
function canManageCommunityChannels(role) {
  return MANAGER_ROLES.has(role);
}

/**
 * Returns true if a channel is a protected default channel.
 * Checks both the persisted `isDefault` flag and known default IDs so legacy
 * community documents without `isDefault` remain protected.
 */
function isDefaultChannel(channel) {
  if (!channel) return false;
  if (channel.isDefault === true) return true;
  if (typeof channel.id === "string") {
    return DEFAULT_CHANNEL_IDS.has(channel.id.trim().toLowerCase());
  }
  return false;
}

/**
 * Derives a URL/room-safe lowercase slug from a channel name or raw identifier.
 */
function slugifyChannelId(raw) {
  if (typeof raw !== "string") return "";
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  let start = 0;
  let end = normalized.length;
  while (start < end && normalized[start] === "-") start += 1;
  while (end > start && normalized[end - 1] === "-") end -= 1;
  let sliced = normalized.slice(start, end).slice(0, CHANNEL_ID_MAX);
  while (sliced.endsWith("-")) {
    sliced = sliced.slice(0, -1);
  }
  return sliced;
}

const createChannelSchema = z
  .object({
    id: z.string().optional(),
    name: z
      .string({ required_error: "Channel name is required." })
      .trim()
      .min(CHANNEL_NAME_MIN, "Channel name is required.")
      .max(
        CHANNEL_NAME_MAX,
        `Channel name cannot exceed ${CHANNEL_NAME_MAX} characters.`
      ),
    type: z
      .enum(CHANNEL_TYPES, {
        errorMap: () => ({
          message: "Channel type must be either 'text' or 'announcement'.",
        }),
      })
      .optional()
      .default("text"),
    description: z
      .string()
      .trim()
      .max(
        CHANNEL_DESCRIPTION_MAX,
        `Channel description cannot exceed ${CHANNEL_DESCRIPTION_MAX} characters.`
      )
      .optional()
      .default(""),
  })
  .strict();

const updateChannelSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(CHANNEL_NAME_MIN, "Channel name cannot be empty.")
      .max(
        CHANNEL_NAME_MAX,
        `Channel name cannot exceed ${CHANNEL_NAME_MAX} characters.`
      )
      .optional(),
    type: z
      .enum(CHANNEL_TYPES, {
        errorMap: () => ({
          message: "Channel type must be either 'text' or 'announcement'.",
        }),
      })
      .optional(),
    description: z
      .string()
      .trim()
      .max(
        CHANNEL_DESCRIPTION_MAX,
        `Channel description cannot exceed ${CHANNEL_DESCRIPTION_MAX} characters.`
      )
      .optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.name !== undefined ||
      val.type !== undefined ||
      val.description !== undefined,
    { message: "At least one channel field (name, type, or description) must be provided." }
  );

const archiveChannelSchema = z
  .object({
    isArchived: z.boolean().optional().default(true),
  })
  .strict();

/**
 * Validates and normalizes channel creation payload against existing channels.
 * Returns `{ error }` on validation failure or `{ channel }` on success.
 */
function validateCreateChannelPayload(payload, existingChannels = []) {
  const parsed = createChannelSchema.safeParse(payload || {});
  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message || "Invalid channel payload.",
    };
  }

  if (existingChannels.length >= MAX_CHANNELS_PER_COMMUNITY) {
    return {
      error: `Community cannot exceed ${MAX_CHANNELS_PER_COMMUNITY} channels.`,
    };
  }

  const { name, type, description } = parsed.data;
  const rawId = parsed.data.id !== undefined ? parsed.data.id.trim().toLowerCase() : "";
  const resolvedId = rawId || slugifyChannelId(name);

  if (
    !resolvedId ||
    resolvedId.length < CHANNEL_ID_MIN ||
    resolvedId.length > CHANNEL_ID_MAX ||
    !CHANNEL_ID_PATTERN.test(resolvedId)
  ) {
    return {
      error: `Channel ID must be ${CHANNEL_ID_MIN}-${CHANNEL_ID_MAX} characters of lowercase letters, numbers, and hyphens.`,
    };
  }

  const duplicate = existingChannels.some(
    (c) => typeof c.id === "string" && c.id.trim().toLowerCase() === resolvedId
  );
  if (duplicate) {
    return {
      error: `A channel with ID '${resolvedId}' already exists in this community.`,
      status: 409,
    };
  }

  return {
    channel: {
      id: resolvedId,
      name,
      type,
      description,
      isDefault: false,
      isArchived: false,
      archivedAt: null,
      archivedBy: null,
    },
  };
}

/**
 * Validates channel update payload.
 * Returns `{ error }` on validation failure or `{ updates }` on success.
 */
function validateUpdateChannelPayload(payload) {
  const parsed = updateChannelSchema.safeParse(payload || {});
  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message || "Invalid channel update payload.",
    };
  }
  return { updates: parsed.data };
}

/**
 * Validates channel archive/unarchive payload.
 * Returns `{ error }` on validation failure or `{ isArchived }` on success.
 */
function validateArchiveChannelPayload(payload) {
  const parsed = archiveChannelSchema.safeParse(payload || {});
  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message || "Invalid archive payload.",
    };
  }
  return { isArchived: parsed.data.isArchived };
}

module.exports = {
  DEFAULT_CHANNEL_IDS,
  CHANNEL_TYPES,
  CHANNEL_ID_MIN,
  CHANNEL_ID_MAX,
  CHANNEL_NAME_MIN,
  CHANNEL_NAME_MAX,
  CHANNEL_DESCRIPTION_MAX,
  MAX_CHANNELS_PER_COMMUNITY,
  canManageCommunityChannels,
  isDefaultChannel,
  slugifyChannelId,
  validateCreateChannelPayload,
  validateUpdateChannelPayload,
  validateArchiveChannelPayload,
};
