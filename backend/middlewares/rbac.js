const ROLES = Object.freeze({
  SUPER_ADMIN: 'super_admin',
  ORGANIZER: 'organizer',
  VENDOR: 'vendor',
  SPEAKER: 'speaker',
  ATTENDEE: 'attendee',
});

const ROLE_PERMISSIONS = Object.freeze({
  [ROLES.SUPER_ADMIN]: ['*'],
  [ROLES.ORGANIZER]: [
    'event:create',
    'event:update',
    'event:delete',
    'event:read',
    'schedule:manage',
    'vendor:manage',
    'speaker:manage',
    'attendee:read',
  ],
  [ROLES.VENDOR]: ['event:read', 'vendor:update_self', 'schedule:read'],
  [ROLES.SPEAKER]: ['event:read', 'speaker:update_self', 'schedule:read'],
  [ROLES.ATTENDEE]: ['event:read', 'schedule:read', 'registration:create'],
});

/**
 * Checks whether a role grants the requested permission.
 * @param {string} role
 * @param {string} permission
 * @returns {boolean}
 */
function hasPermission(role, permission) {
  const perms = ROLE_PERMISSIONS[role];
  if (!perms) return false;
  return perms.includes('*') || perms.includes(permission);
}

/**
 * Express middleware enforcing RBAC permission checks.
 * @param {string} permission
 */
function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!hasPermission(req.user.role, permission)) {
      return res.status(403).json({ error: `Forbidden: missing permission '${permission}'` });
    }
    return next();
  };
}

/**
 * Express middleware enforcing multi-tenant isolation.
 * Ensures non-super_admin users cannot access resources belonging to another tenant.
 */
function enforceTenantIsolation(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  if (req.user.role === ROLES.SUPER_ADMIN) {
    req.tenantScope = req.params?.tenantId || req.query?.tenantId || req.body?.tenantId || null;
    return next();
  }

  const userTenantId = req.user.tenantId;
  if (!userTenantId) {
    return res.status(403).json({ error: 'Tenant context required' });
  }

  const requestedTenantId = req.params?.tenantId || req.query?.tenantId || req.body?.tenantId;
  if (requestedTenantId && String(requestedTenantId) !== String(userTenantId)) {
    return res.status(403).json({ error: 'Forbidden: cross-tenant access denied' });
  }

  req.tenantScope = userTenantId;
  return next();
}

/**
 * Scopes a database filter object by the authenticated request's tenantScope.
 * @param {object} filter
 * @param {object} req
 * @returns {object}
 */
function scopeQueryByTenant(filter = {}, req) {
  if (req?.tenantScope) {
    return { ...filter, tenantId: req.tenantScope };
  }
  return { ...filter };
}

module.exports = {
  ROLES,
  ROLE_PERMISSIONS,
  hasPermission,
  requirePermission,
  enforceTenantIsolation,
  scopeQueryByTenant,
};
