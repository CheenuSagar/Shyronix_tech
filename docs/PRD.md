# Product Requirements Document (PRD) — VINXA LIVE

## 1. Product Vision
VINXA LIVE is an India-first AI meeting intelligence platform built for engineering, product, fintech, and enterprise teams operating across Indian English (`en-IN`), Hindi (`hi-IN`), and Hinglish (`hi-en`).

## 2. Core User Personas
1. **Meeting Lead / PM**: Starts meetings, captures live transcripts, reviews AI summaries, approves decisions, tracks action items with Indian deadlines.
2. **Team Member / Engineer**: Catches up on missed meetings, queries EVIA for evidence-linked answers, exports meeting records.
3. **Compliance / Org Admin**: Configures PII redaction, retention windows, RBAC roles, trusted devices, and reviews audit logs.

## 3. Functional Scope (Phases 0–5)
- **Authentication & Multi-Tenancy**: Registration, login, JWT access + rotating refresh tokens, RBAC (`owner`, `admin`, `member`, `viewer`), strict org isolation.
- **Live Recording & Transcription**: Microphone capture via browser/Tauri, real-time WebSocket streaming with sequence replay on reconnect, WAV/WebM upload & acoustic speaker diarization.
- **India-First Intelligence**: Hinglish/Hindi/English tagging, Indian relative date resolution (`aaj`, `kal`, `parso`, `agle somvar`, `DD/MM/YYYY`), Aadhaar/PAN/UPI/phone/email PII detection & redaction.
- **EVIA & Knowledge Vault**: Grounded Q&A with clickable transcript citations, missed-meeting briefings, cross-meeting search, project memory, and decision conflict detection.
- **Desktop Companion**: Tauri v2 native permission/recording/notification bridge and persistent offline mutation queue with exponential backoff sync.
