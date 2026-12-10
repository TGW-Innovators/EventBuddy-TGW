const ROLE_DASHBOARD_PATHS = {
  admin: "/admin",
  organizer: "/organizer",
  judge: "/profile",
  participant: "/participant",
};

/**
 * Maps a user role to its valid frontend route defined in App.jsx.
 *
 * @param {string} role
 * @returns {string}
 */
export function getDashboardPathForRole(role) {
  return ROLE_DASHBOARD_PATHS[role] || ROLE_DASHBOARD_PATHS.participant;
}

const DEFAULT_TRUSTED_ORIGIN = "https://eventbuddy.local";
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;

/**
 * Resolves the trusted application origin from an explicit origin, the browser
 * window origin, or a safe fallback origin for non-browser environments.
 *
 * @param {string} [trustedOrigin]
 * @returns {string}
 */
function resolveTrustedOrigin(trustedOrigin) {
  const browserOrigin =
    typeof globalThis !== "undefined" &&
    globalThis.window?.location?.origin &&
    globalThis.window.location.origin !== "null"
      ? globalThis.window.location.origin
      : undefined;

  const candidate = trustedOrigin ?? browserOrigin ?? DEFAULT_TRUSTED_ORIGIN;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return DEFAULT_TRUSTED_ORIGIN;
    }
    return parsed.origin;
  } catch {
    return DEFAULT_TRUSTED_ORIGIN;
  }
}

/**
 * Checks whether a redirect candidate contains unsafe characters or path prefixes,
 * including up to two rounds of percent-decoding to catch encoded bypasses.
 *
 * @param {string} candidate
 * @returns {boolean}
 */
function hasUnsafeRedirectTarget(candidate) {
  let current = candidate;

  for (let round = 0; round < 3; round += 1) {
    if (
      !current.startsWith("/") ||
      current.startsWith("//") ||
      current.includes("\\") ||
      CONTROL_CHAR_REGEX.test(current)
    ) {
      return true;
    }

    let decoded;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      // Reject malformed percent-encoding on the raw input; stop if a subsequent
      // round encounters a literal '%' produced by an earlier decode (e.g. %25).
      return round === 0;
    }

    if (decoded === current) {
      break;
    }
    current = decoded;
  }

  return false;
}

/**
 * Ensures redirect targets stay within the trusted application origin
 * (rejecting external URLs, protocol-relative URLs, backslashes, and encoded variants).
 *
 * @param {string | null | undefined} redirectUrl
 * @param {string} [fallback="/"]
 * @param {string} [trustedOrigin]
 * @returns {string}
 */
export function getSafeRedirectPath(redirectUrl, fallback = "/", trustedOrigin) {
  if (typeof redirectUrl !== "string") return fallback;

  const trimmed = redirectUrl.trim();
  if (!trimmed || hasUnsafeRedirectTarget(trimmed)) {
    return fallback;
  }

  const origin = resolveTrustedOrigin(trustedOrigin);

  try {
    const resolved = new URL(trimmed, origin);
    if (
      resolved.origin !== origin ||
      resolved.username ||
      resolved.password ||
      hasUnsafeRedirectTarget(resolved.pathname)
    ) {
      return fallback;
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return fallback;
  }
}
