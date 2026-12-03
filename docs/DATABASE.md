# Database Design — VINXA LIVE

VINXA LIVE uses SQLite (`node:sqlite` `DatabaseSync` in Node.js 24) with `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, and tracked SQL migrations in `backend/migrations/`.

## Core Tables (`001_init.sql`)
- `users`: User accounts, scrypt password hashes (`salt:derivedKey`), locale, avatar color.
- `organizations`: Tenant root (`id`, `slug`, `retention_days`, `auto_redact_pii`, `default_language`).
- `org_memberships`: Composite PK `(org_id, user_id)` with RBAC role (`owner | admin | member | viewer`).
- `refresh_tokens`: SHA-256 hashed refresh tokens with `revoked_at` rotation tracking.
- `projects`: Organization-scoped project workspaces (`code`, `name`, `status`).
- `meetings`: Core meeting lifecycle (`scheduled | recording | paused | processing | completed | failed`), `project_id`, `is_redacted`, `duration_ms`.
- `recording_metadata`: Audio capture metadata, SHA-256 checksum, sample rate, storage key.
- `transcript_segments`: Ordered (`sequence`) speaker-diarized utterances storing both `text` and `redacted_text`, `language`, `has_pii`, `pii_types_json`, and `source`.
- `meeting_summaries`: Grounded summary overview, key points JSON, missed-meeting brief, and chronological chapters JSON.
- `decisions`: Tracked decisions linked to `evidence_segment_id` and `effective_date`.
- `action_items`: Extracted/manual tasks with assignee, `due_date_iso`, `due_date_source_text`, priority, and status.
- `conflicts`: Cross-meeting contradiction records linking `source_meeting_id` and `conflicting_meeting_id`.
- `evia_queries`: Persisted EVIA Q&A responses with confidence and JSON citation array.
- `notifications`, `integrations`, `devices`, `audit_logs`: Enterprise governance and observability tables.
