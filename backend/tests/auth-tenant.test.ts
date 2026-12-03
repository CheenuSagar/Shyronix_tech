import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createVinxaApp, type VinxaAppInstance } from '../app/appFactory.ts';

async function startTestServer(overrides = {}) {
  const app = createVinxaApp({
    databasePath: ':memory:',
    port: 0,
    rateLimitMaxRequests: 500,
    ...overrides
  });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', () => resolve()));
  const addr = app.server.address() as { port: number };
  return { app, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function apiJson(baseUrl: string, path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {})
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {})
  });
  const json = await res.json();
  return { status: res.status, headers: res.headers, json };
}

describe('Phase 0 & 4: Authentication, RBAC, Tenant Isolation, and Validation', () => {
  let app: VinxaAppInstance;
  let baseUrl: string;

  beforeEach(async () => {
    const started = await startTestServer();
    app = started.app;
    baseUrl = started.baseUrl;
  });

  afterEach(async () => {
    await app.close();
  });

  it('registers user, signs in, rotates refresh token, and revokes on logout', async () => {
    const reg = await apiJson(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'ananya@example.in',
        password: 'StrongPassword123!',
        fullName: 'Ananya Sharma',
        organizationName: 'Nava Labs'
      }
    });
    assert.equal(reg.status, 200);
    assert.ok(reg.json.accessToken);
    assert.ok(reg.json.refreshToken);
    assert.equal(reg.json.role, 'owner');
    assert.equal(reg.json.organization.name, 'Nava Labs');

    // Duplicate email rejected with 409
    const dup = await apiJson(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'ananya@example.in', password: 'StrongPassword123!', fullName: 'Duplicate' }
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.error.code, 'EMAIL_EXISTS');

    // Login succeeds
    const login = await apiJson(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'ananya@example.in', password: 'StrongPassword123!' }
    });
    assert.equal(login.status, 200);
    assert.ok(login.json.accessToken);

    // Refresh rotates token
    const refreshed = await apiJson(baseUrl, '/api/v1/auth/refresh', {
      method: 'POST',
      body: { refreshToken: login.json.refreshToken }
    });
    assert.equal(refreshed.status, 200);
    assert.notEqual(refreshed.json.refreshToken, login.json.refreshToken);

    // Old refresh token cannot be reused
    const reuse = await apiJson(baseUrl, '/api/v1/auth/refresh', {
      method: 'POST',
      body: { refreshToken: login.json.refreshToken }
    });
    assert.equal(reuse.status, 401);

    // Logout revokes active refresh token
    const logout = await apiJson(baseUrl, '/api/v1/auth/logout', {
      method: 'POST',
      body: { refreshToken: refreshed.json.refreshToken }
    });
    assert.equal(logout.status, 200);
    const afterLogout = await apiJson(baseUrl, '/api/v1/auth/refresh', {
      method: 'POST',
      body: { refreshToken: refreshed.json.refreshToken }
    });
    assert.equal(afterLogout.status, 401);
  });

  it('enforces strict cross-tenant isolation and RBAC roles', async () => {
    const tenantA = await apiJson(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'ownerA@alpha.in', password: 'Password123!', fullName: 'Alpha Owner', organizationName: 'Alpha Org' }
    });
    const tenantB = await apiJson(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'ownerB@beta.in', password: 'Password123!', fullName: 'Beta Owner', organizationName: 'Beta Org' }
    });

    const meetingA = await apiJson(baseUrl, '/api/v1/meetings', {
      method: 'POST',
      token: tenantA.json.accessToken,
      body: { title: 'Confidential Board Review', language: 'en-IN' }
    });
    assert.equal(meetingA.status, 200);

    // Tenant B attempting to read or delete Tenant A's meeting must fail with 403
    const crossRead = await apiJson(baseUrl, `/api/v1/meetings/${meetingA.json.id}`, {
      token: tenantB.json.accessToken
    });
    assert.equal(crossRead.status, 403);
    assert.equal(crossRead.json.error.code, 'TENANT_ISOLATION_VIOLATION');

    const crossDelete = await apiJson(baseUrl, `/api/v1/meetings/${meetingA.json.id}`, {
      method: 'DELETE',
      token: tenantB.json.accessToken
    });
    assert.equal(crossDelete.status, 403);

    // Unauthenticated request returns 401
    const unauth = await apiJson(baseUrl, '/api/v1/meetings');
    assert.equal(unauth.status, 401);

    // Register a second user and add them as 'viewer' to Alpha Org
    await apiJson(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'viewer@alpha.in', password: 'Password123!', fullName: 'Viewer User' }
    });
    const addMember = await apiJson(baseUrl, `/api/v1/organizations/${tenantA.json.organization.id}/members`, {
      method: 'POST',
      token: tenantA.json.accessToken,
      body: { email: 'viewer@alpha.in', role: 'viewer' }
    });
    assert.equal(addMember.status, 200);

    const viewerLogin = await apiJson(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'viewer@alpha.in', password: 'Password123!', orgId: tenantA.json.organization.id }
    });
    assert.equal(viewerLogin.json.role, 'viewer');

    // Viewer can read meetings, cannot create or access admin audit logs
    const viewerList = await apiJson(baseUrl, '/api/v1/meetings', { token: viewerLogin.json.accessToken });
    assert.equal(viewerList.status, 200);
    assert.equal(viewerList.json.length, 1);

    const viewerCreate = await apiJson(baseUrl, '/api/v1/meetings', {
      method: 'POST',
      token: viewerLogin.json.accessToken,
      body: { title: 'Unauthorized Meeting' }
    });
    assert.equal(viewerCreate.status, 403);
    assert.equal(viewerCreate.json.error.code, 'FORBIDDEN');

    const viewerAudit = await apiJson(baseUrl, '/api/v1/admin/audit-logs', {
      token: viewerLogin.json.accessToken
    });
    assert.equal(viewerAudit.status, 403);
  });

  it('validates payloads and enforces rate limits', async () => {
    const invalidReg = await apiJson(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'not-an-email', password: '123', fullName: 'A' }
    });
    assert.equal(invalidReg.status, 400);
    assert.equal(invalidReg.json.error.code, 'VALIDATION_ERROR');
    assert.ok(invalidReg.json.error.requestId);

    // Rate limit test with tight limit server
    await app.close();
    const tight = await startTestServer({ rateLimitMaxRequests: 3, rateLimitWindowMs: 60000 });
    app = tight.app;
    baseUrl = tight.baseUrl;

    for (let i = 0; i < 3; i += 1) {
      const ok = await apiJson(baseUrl, '/api/v1/health');
      assert.equal(ok.status, 200);
    }
    const limited = await apiJson(baseUrl, '/api/v1/health');
    assert.equal(limited.status, 429);
    assert.equal(limited.json.error.code, 'RATE_LIMIT_EXCEEDED');
    assert.ok(limited.headers.get('retry-after'));
  });
});
