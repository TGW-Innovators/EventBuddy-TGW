const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  ROLES,
  hasPermission,
  requirePermission,
  enforceTenantIsolation,
  scopeQueryByTenant,
} = require('../middlewares/rbac');

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe('RBAC & Multi-Tenant Isolation Middleware', () => {
  it('evaluates role permissions accurately', () => {
    assert.equal(hasPermission(ROLES.SUPER_ADMIN, 'anything:goes'), true);
    assert.equal(hasPermission(ROLES.ORGANIZER, 'schedule:manage'), true);
    assert.equal(hasPermission(ROLES.ATTENDEE, 'event:delete'), false);
  });

  it('requirePermission returns 401 when unauthenticated and 403 when unauthorized', () => {
    const mw = requirePermission('event:delete');
    const res1 = createMockRes();
    mw({}, res1, () => {});
    assert.equal(res1.statusCode, 401);

    const res2 = createMockRes();
    mw({ user: { role: ROLES.ATTENDEE } }, res2, () => {});
    assert.equal(res2.statusCode, 403);

    let nextCalled = false;
    mw({ user: { role: ROLES.ORGANIZER } }, createMockRes(), () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
  });

  it('enforceTenantIsolation blocks cross-tenant access for non-super_admin users', () => {
    const res = createMockRes();
    let nextCalled = false;
    enforceTenantIsolation(
      { user: { role: ROLES.ORGANIZER, tenantId: 'tenant-a' }, params: { tenantId: 'tenant-b' } },
      res,
      () => {
        nextCalled = true;
      }
    );
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
  });

  it('enforceTenantIsolation allows matching tenant and scopes DB queries', () => {
    const req = { user: { role: ROLES.ORGANIZER, tenantId: 'tenant-a' }, params: { tenantId: 'tenant-a' } };
    let nextCalled = false;
    enforceTenantIsolation(req, createMockRes(), () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.deepEqual(scopeQueryByTenant({ status: 'active' }, req), { status: 'active', tenantId: 'tenant-a' });
  });
});
