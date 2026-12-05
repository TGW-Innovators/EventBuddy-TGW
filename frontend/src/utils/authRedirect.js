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

/**
 * Ensures redirect targets stay within the application (no external or protocol-relative URLs).
 *
 * @param {string | null | undefined} redirectUrl
 * @param {string} [fallback="/"]
 * @returns {string}
 */
export function getSafeRedirectPath(redirectUrl, fallback = "/") {
  if (typeof redirectUrl !== "string") return fallback;
  const trimmed = redirectUrl.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return fallback;
  }
  return trimmed;
}
