# API Reference — VINXA LIVE (`/api/v1` & WebSockets)

Machine-readable OpenAPI 3.1 schema: [`docs/openapi.json`](openapi.json) and live at `GET /api/v1/openapi.json`.

## Authentication & Authorization
- All protected endpoints require `Authorization: Bearer <accessToken>`.
- Access tokens are HMAC-SHA256 JWTs containing `{ sub, orgId, role, email, type: "access", exp }`.
- Refresh tokens rotate on every `/api/v1/auth/refresh` call; previous tokens are immediately revoked.
- Every resource check verifies `resource.orgId === actor.orgId` (`403 TENANT_ISOLATION_VIOLATION` on mismatch) and checks RBAC permission (`403 FORBIDDEN` when insufficient).

## Standard Error Format
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Field 'email' is invalid",
    "requestId": "uuid",
    "details": [{ "field": "email", "message": "Valid email address is required" }]
  }
}
```

## Rate Limits
- Sliding-window limiter (default `200` requests per `60000` ms per client IP, configurable via `RATE_LIMIT_MAX_REQUESTS` and `RATE_LIMIT_WINDOW_MS`).
- Responses include `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, and `Retry-After` on `429 RATE_LIMIT_EXCEEDED`.

## WebSocket Streaming (`/ws/v1/meetings/:meetingId`)
- Connect with query parameters: `?token=<accessToken>&lastSequence=<n>`.
- Server responds with `connection.ready` replaying any segments with `sequence > lastSequence`.
- Client messages: `ping`, `audio.chunk`, `transcript.partial`, `transcript.final`.
- Server broadcasts: `pong`, `audio.telemetry`, `transcript.partial`, `transcript.segment`, `meeting.status`.
