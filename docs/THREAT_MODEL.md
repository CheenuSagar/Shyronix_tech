# Threat Model — VINXA LIVE

| Threat | Asset at Risk | Mitigation Implemented | Residual Risk / Operational Control |
| :--- | :--- | :--- | :--- |
| Cross-tenant data leakage | Meetings, transcripts, decisions | Token-bound `orgId` + `assertTenantAccess` on every read/write/WS upgrade | Ensure reverse proxy strips forged headers |
| Credential / token theft | User sessions | `scrypt` hashing, short-lived access JWTs, refresh token rotation & revocation | Deploy over TLS (`https://` / `wss://`) in production |
| Sensitive PII exposure in transcripts | Aadhaar, PAN, UPI, phone, email | Real-time `redactSensitiveInfo` producing `redacted_text` + permanent purge endpoint | Regex patterns may miss non-standard spoken digits |
| Malicious / malformed audio upload | Server memory & parser | Strict RIFF/WAVE PCM validation, 25 MiB cap, rejects empty/non-PCM payloads | Run antivirus scanning in object storage pipeline if deployed at scale |
| DoS / API abuse | Availability | Sliding-window rate limiter with `429` + `Retry-After` headers | Add edge WAF / CDN rate limiting in production |
| Privilege escalation | Org governance & deletions | `assertPermission` RBAC checks on every route and WebSocket write event | Audit `org_memberships` changes via `audit_logs` |
