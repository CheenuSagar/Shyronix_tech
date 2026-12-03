# Product Roadmap — VINXA LIVE

## Completed (v1.0.0)
- **Phase 0**: Modular TypeScript monorepo, SQLite WAL database & migrations, scrypt/JWT auth, RBAC, rate limiting, OpenAPI 3.1, Command Centre UI shell.
- **Phase 1**: Meeting lifecycle, microphone & WAV recording upload, WebSocket live streaming, acoustic speaker diarization, transcript viewer, summaries, decisions, action items, search, MD/JSON/TXT export.
- **Phase 2**: Hindi/Hinglish/Indian-English tagging, Indian relative date & DMY deadline parsing, Aadhaar/PAN/UPI/phone/email PII redaction, WebSocket `lastSequence` reconnect recovery.
- **Phase 3**: EVIA evidence-linked Q&A copilot, missed-meeting briefings, project memory, cross-meeting conflict detection, chapters & highlights.
- **Phase 4**: Multi-tenant isolation, org member management, device registry, retention policy controls, audit logs.
- **Phase 5**: Tauri v2 desktop companion scaffold, native permissions/recording/notification commands, disk-persisted offline sync queue.

## Next Milestones (v1.1+)
- Streaming Whisper / Sarvam AI Hindi-Hinglish WebSocket ASR adapter for real-time sub-second audio-to-text decoding.
- PostgreSQL + pgvector adapter for multi-node enterprise clusters and semantic vector search.
- Signed S3/MinIO object storage for encrypted audio archives with automated retention lifecycle sweepers.
- OAuth 2.0 PKCE flows for Google Calendar, Microsoft Teams, Slack, and Jira Cloud.
