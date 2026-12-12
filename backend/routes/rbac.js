const express = require('express');
const { protect } = require('../middlewares/auth');
const {
  ROLES,
  requirePermission,
  enforceTenantIsolation,
  scopeQueryByTenant,
  recordAuditLog,
} = require('../middlewares/rbac');
const User = require('../models/User');
const { AuditLog } = require('../models/AuditLog');

const router = express.Router();

// PATCH /api/rbac/users/:userId/role - Update a user's role with tenant isolation & audit logging
router.patch(
  '/users/:userId/role',
  protect,
  requirePermission('registration:manage'),
  enforceTenantIsolation,
  async (req, res) => {
    try {
      const { role } = req.body;
      if (!Object.values(ROLES).includes(role)) {
        return res.status(400).json({ success: false, error: 'Invalid role' });
      }

      const targetFilter = scopeQueryByTenant({ _id: req.params.userId }, req);
      const user = await User.findOne(targetFilter);
      if (!user) {
        return res.status(404).json({ success: false, error: 'User not found in tenant scope' });
      }

      const previousRole = user.role;
      user.role = role;
      await user.save();

      await recordAuditLog(AuditLog, {
        actor: req.user,
        action: 'user.role.updated',
        targetType: 'User',
        targetId: user._id,
        metadata: { previousRole, newRole: role },
      });

      return res.status(200).json({ success: true, userId: user._id, role: user.role });
    } catch (err) {
      return res.status(400).json({ success: false, error: err.message });
    }
  }
);

// GET /api/rbac/audit-logs - Fetch tenant-scoped RBAC audit logs
router.get(
  '/audit-logs',
  protect,
  requirePermission('audit:read'),
  enforceTenantIsolation,
  async (req, res) => {
    try {
      const filter = scopeQueryByTenant({}, req);
      const logs = await AuditLog.find(filter).sort({ createdAt: -1 }).limit(100).lean();
      return res.status(200).json({ success: true, logs });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  }
);

module.exports = router;
