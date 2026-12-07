const ROLES = Object.freeze({
  ADMIN: 'admin',
  ORGANIZER: 'organizer',
  JUDGE: 'judge',
  PARTICIPANT: 'participant',
});

const ROLE_PERMISSIONS = Object.freeze({
  [ROLES.ADMIN]: ['*'],
  [ROLES.ORGANIZER]: [
    'event:create',
    'event:update',
    'event:delete',
    'event:read',
    'schedule:manage',
    'registration:manage',
    'submission:read',
    'audit:read',
  ],
  [ROLES.JUDGE]: ['event:read', 'submission:read', 'submission:evaluate', 'schedule:read'],
  [ROLES.PARTICIPANT]: ['event:read', 'schedule:read', 'registration:create', 'submission:create'],
});

/**
 * Checks whether a role grants the requested permission.
 */
function hasPermission(role, permission) {
  const perms = ROLE_PERMISSIONS[role];
  if (!perms) return false;
  return perms.includes('*') || perms.includes(permission);
}

/**
 * Express middleware enforcing RBAC permission checks.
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
 * Admins may operate across tenants; other roles are restricted to req.user.tenantId.
 */
function enforceTenantIsolation(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  if (req.user.role === ROLES.ADMIN) {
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
 * Authorizes a Socket.IO client for a tenant-scoped room/channel.
 */
function authorizeSocketTenant(user, targetTenantId) {
  if (!user) return false;
  if (user.role === ROLES.ADMIN) return true;
  if (!user.tenantId || !targetTenantId) return false;
  return String(user.tenantId) === String(targetTenantId);
}

/**
 * Scopes a Mongoose filter object by the authenticated request's tenantScope.
 */
function scopeQueryByTenant(filter = {}, req) {
  if (req?.tenantScope) {
    return { ...filter, tenantId: req.tenantScope };
  }
  return { ...filter };
}

/**
 * Records an audit log entry for sensitive RBAC or tenant operations.
 */
async function recordAuditLog(AuditLogModel, { actor, action, targetType, targetId, metadata = {} }) {
  if (!AuditLogModel || !actor) return null;
  return AuditLogModel.create({
    actorId: actor._id,
    actorRole: actor.role,
    tenantId: actor.tenantId || null,
    action,
    targetType,
    targetId: String(targetId),
    metadata,
  });
}

module.exports = {
  ROLES,
  ROLE_PERMISSIONS,
  hasPermission,
  requirePermission,
  enforceTenantIsolation,
  authorizeSocketTenant,
  scopeQueryByTenant,
  recordAuditLog,
};
