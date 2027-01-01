export const DEFAULT_CHANNEL_IDS = new Set([
  "general",
  "announcements",
  "submissions",
  "results",
]);

export const CHANNEL_ID_MIN = 2;
export const CHANNEL_ID_MAX = 40;
export const CHANNEL_NAME_MAX = 50;
export const CHANNEL_DESCRIPTION_MAX = 200;
const CHANNEL_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MANAGER_ROLES = new Set(["admin", "organizer", "moderator"]);

/**
 * Returns true when the current user has organizer/moderator/admin permissions
 * to manage community channels or post in announcement channels.
 */
export function canManageCommunityChannels({
  userRole,
  communityRole,
  isOrganizer = false,
} = {}) {
  if (isOrganizer) return true;
  if (MANAGER_ROLES.has(communityRole)) return true;
  if (userRole === "admin") return true;
  return false;
}

/**
 * Returns true when a channel is a protected default channel.
 */
export function isDefaultChannel(channel) {
  if (!channel) return false;
  if (channel.isDefault === true) return true;
  if (typeof channel.id === "string") {
    return DEFAULT_CHANNEL_IDS.has(channel.id.trim().toLowerCase());
  }
  return false;
}

/**
 * Returns true when the user can post messages or create polls in the channel.
 * Archived channels are strictly read-only for everyone; announcement channels
 * allow only organizers, moderators, and admins.
 */
export function canPostInChannel(channel, canManage = false) {
  if (!channel) return false;
  if (channel.isArchived) return false;
  if (channel.type === "announcement") return Boolean(canManage);
  return true;
}

/**
 * Derives a URL/room-safe lowercase slug from a channel name or raw ID.
 */
export function slugifyChannelId(raw) {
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

/**
 * Validates channel creation or edit form fields before API submission.
 * Returns `{ valid: true, data }` or `{ valid: false, error }`.
 */
export function validateChannelForm(
  { name = "", id = "", type = "text", description = "", isEdit = false } = {},
  existingChannels = []
) {
  const trimmedName = typeof name === "string" ? name.trim() : "";
  if (!trimmedName) {
    return { valid: false, error: "Channel name is required." };
  }
  if (trimmedName.length > CHANNEL_NAME_MAX) {
    return {
      valid: false,
      error: `Channel name cannot exceed ${CHANNEL_NAME_MAX} characters.`,
    };
  }

  if (type !== "text" && type !== "announcement") {
    return {
      valid: false,
      error: "Channel type must be either 'text' or 'announcement'.",
    };
  }

  const trimmedDescription =
    typeof description === "string" ? description.trim() : "";
  if (trimmedDescription.length > CHANNEL_DESCRIPTION_MAX) {
    return {
      valid: false,
      error: `Description cannot exceed ${CHANNEL_DESCRIPTION_MAX} characters.`,
    };
  }

  if (!isEdit) {
    const rawId = typeof id === "string" ? id.trim().toLowerCase() : "";
    const resolvedId = rawId || slugifyChannelId(trimmedName);

    if (
      !resolvedId ||
      resolvedId.length < CHANNEL_ID_MIN ||
      resolvedId.length > CHANNEL_ID_MAX ||
      !CHANNEL_ID_PATTERN.test(resolvedId)
    ) {
      return {
        valid: false,
        error: `Channel ID must be ${CHANNEL_ID_MIN}-${CHANNEL_ID_MAX} characters of lowercase letters, numbers, and hyphens.`,
      };
    }

    const duplicate = (existingChannels || []).some(
      (c) =>
        typeof c?.id === "string" &&
        c.id.trim().toLowerCase() === resolvedId
    );
    if (duplicate) {
      return {
        valid: false,
        error: `A channel with ID '${resolvedId}' already exists.`,
      };
    }

    return {
      valid: true,
      data: {
        id: resolvedId,
        name: trimmedName,
        type,
        description: trimmedDescription,
      },
    };
  }

  return {
    valid: true,
    data: {
      name: trimmedName,
      type,
      description: trimmedDescription,
    },
  };
}

/**
 * Partitions community channels into active and archived lists.
 */
export function partitionChannels(channels = []) {
  const activeChannels = [];
  const archivedChannels = [];
  for (const ch of channels || []) {
    if (!ch || !ch.id) continue;
    if (ch.isArchived) {
      archivedChannels.push(ch);
    } else {
      activeChannels.push(ch);
    }
  }
  return { activeChannels, archivedChannels };
}

/**
 * Keeps the currently selected channel if it still exists (including archived
 * channels for read-only history), otherwise falls back to the first active channel.
 */
export function resolveActiveChannelId(channels = [], currentChannelId) {
  if (!Array.isArray(channels) || channels.length === 0) {
    return currentChannelId || "general";
  }
  if (
    currentChannelId &&
    channels.some((c) => c && c.id === currentChannelId)
  ) {
    return currentChannelId;
  }
  const firstActive = channels.find((c) => c && !c.isArchived);
  return firstActive?.id || channels[0]?.id || "general";
}

/**
 * Immutably applies a channel list update to the community object.
 */
export function applyChannelsUpdate(community, nextChannels) {
  if (!community || !Array.isArray(nextChannels)) return community;
  return {
    ...community,
    channels: nextChannels,
  };
}
