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
function getDashboardPathForRole(role) {
  return ROLE_DASHBOARD_PATHS[role] || ROLE_DASHBOARD_PATHS.participant;
}

module.exports = { getDashboardPathForRole };
