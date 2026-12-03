# Security Architecture — VINXA LIVE

## Implemented Controls
1. **Password Storage**: 16-byte random salt + `crypto.scryptSync(..., 64)` compared with `crypto.timingSafeEqual`.
2. **Token Security**: HMAC-SHA256 signed JWTs with timing-safe signature verification; refresh tokens stored only as SHA-256 hashes and rotated on use.
3. **Tenant Isolation**: Every query filters by `org_id` from the verified token; single-record lookups call `assertTenantAccess(resourceOrgId, actorOrgId)`.
4. **Role-Based Access Control (RBAC)**: Strict permission sets for `viewer`, `member`, `admin`, and `owner`.
5. **HTTP Hardening**: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, allowlisted CORS origins, JSON body cap (2 MiB), audio upload cap (25 MiB).
6. **Audit Trail**: Auth events, meeting creation/deletion, PII redactions, data exports, member role changes, and retention policy edits are logged to `audit_logs`.
7. **Secrets Hygiene**: Secrets are read strictly from environment variables (`.env` excluded from Git; `.env.example` contains placeholders only).
