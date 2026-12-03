# System Architecture — VINXA LIVE

## 1. High-Level Topology

```text
+-------------------+       HTTPS / WSS        +----------------------------------+
|  apps/web (React) | <----------------------> |  backend/app/api                 |
|  apps/desktop     |                          |   - ApiRouter (/api/v1/*)        |
|  (Tauri v2 + Sync)|                          |   - MeetingWebSocketGateway      |
+-------------------+                          +----------------+-----------------+
                                                                |
          +-----------------------------------------------------+-------------------+
          |                          |                          |                   |
          v                          v                          v                   v
+-------------------+    +----------------------+    +--------------------+   +------------------+
| security/         |    | speech/ & recording/ |    | ai/                |   | services/        |
| - scrypt + JWT    |    | - WAV PCM parser     |    | - Extractive/LLM   |   | - AuthService    |
| - RBAC & Tenant   |    | - Acoustic diarizer  |    |   summary & action |   | - MeetingService |
|   isolation       |    | - PII redactor       |    | - EVIA RAG engine  |   | - EnterpriseSvc  |
| - Rate limiter    |    | - Indian date NLP    |    | - Conflict detector|   | - AuditService   |
+-------------------+    +----------------------+    +--------------------+   +------------------+
                                                                |
                                                                v
                                                    +----------------------+
                                                    | SQLite (node:sqlite) |
                                                    | WAL + Foreign Keys   |
                                                    +----------------------+
```

## 2. Integration Boundaries
- **Speech-to-Text (`STT_PROVIDER`)**: Defaults to `local` (deterministic WAV PCM parser + zero-crossing pitch-proxy speaker diarizer + Hinglish/Hindi/Indian-English classifier). Supports external OpenAI Whisper API when `STT_PROVIDER=openai` and `OPENAI_API_KEY` is provided.
- **AI Intelligence (`AI_PROVIDER`)**: Defaults to `local` (extractive cue-based summary, decision/action extraction, BM25-style EVIA evidence retrieval). Supports OpenAI Chat Completions when `AI_PROVIDER=openai` and `OPENAI_API_KEY` is provided.
- **Desktop (`apps/desktop`)**: Uses Tauri v2 IPC commands when running inside the native shell and gracefully falls back to browser Web APIs when running in web mode.
