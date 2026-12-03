# Privacy & DPDP Compliance — VINXA LIVE

## Sensitive Information Detection & Redaction
VINXA LIVE scans every incoming transcript segment (`backend/app/speech/piiRedactor.ts`) for Indian and enterprise PII:
- **Aadhaar** (12-digit patterns) -> `[AADHAAR_REDACTED]`
- **PAN** (`[A-Z]{5}\d{4}[A-Z]`) -> `[PAN_REDACTED]`
- **Indian Mobile Numbers** (`+91` / 10-digit starting 6–9) -> `[PHONE_REDACTED]`
- **UPI Handles** (`@oksbi`, `@okaxis`, `@okicici`, `@okhdfcbank`, `@ybl`, `@paytm`, `@upi`, `@ibl`, `@axl`) -> `[UPI_REDACTED]`
- **Email & Payment Cards** -> `[EMAIL_REDACTED]`, `[CARD_REDACTED]`

## User & Tenant Controls
- `POST /api/v1/privacy/redact/:meetingId`: Permanently overwrites stored segment `text` with `redacted_text` and flags the meeting as redacted.
- `PATCH /api/v1/privacy/settings`: Configures tenant retention window (`retentionDays`) and default auto-redaction (`autoRedactPii`).
- `POST /api/v1/privacy/export-my-data`: Exports user profile, org settings, and meetings list.
- `DELETE /api/v1/meetings/:id`: Cascades database deletion across recordings, transcripts, summaries, decisions, and action items, and deletes uploaded audio files from disk.
