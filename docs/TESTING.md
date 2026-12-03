# Testing & Quality Assurance — VINXA LIVE

## Test Suites
1. **Backend Integration & Security (`npm run test:backend`)**:
   - `backend/tests/auth-tenant.test.ts`: Registration, login, refresh token rotation, revocation, cross-tenant isolation (`403 TENANT_ISOLATION_VIOLATION`), RBAC roles (`viewer`/`owner`), payload validation, sliding-window rate limiting (`429`).
   - `backend/tests/meeting-recording-speech.test.ts`: Real 2-speaker WAV audio fixture upload & acoustic diarization, empty/invalid audio rejection, file purge on meeting deletion, WebSocket live streaming & `lastSequence` reconnect replay, PII redaction, Indian Hinglish deadlines.
   - `backend/tests/evia-enterprise-benchmark.test.ts`: Grounded summaries, decisions/actions extraction, conflict detection, EVIA citation Q&A, cross-meeting search, Markdown export, and 5-condition speech pipeline latency/accuracy measurement.
2. **Frontend Component & UI (`npm run test:frontend`)**:
   - `apps/web/tests/frontend.test.ts`: `AuthScreen` form toggles and error alerts, `App` Command Centre navigation and loading, `MeetingWorkspace` transcript rendering, responsive CSS breakpoints, and offline queue persistence.
3. **Desktop Offline Sync & Bridge (`npm --workspace=@vinxa/desktop test`)**:
   - `apps/desktop/tests/desktop.test.ts`: Disk-backed offline queue persistence, exponential backoff retry & sync flush, Tauri IPC bridge & fallback behavior.
4. **End-to-End Browser Flow (`npm run test:e2e`)**:
   - `scripts/run-e2e.mjs`: Playwright Chromium/Edge full lifecycle test from registration -> sign in -> meeting creation -> mic permission -> live recording -> WebSocket segments -> 2-speaker WAV upload -> stop -> summary -> decisions -> actions -> browser refresh -> search -> EVIA -> export -> delete.

## Speech Benchmark Conditions
Measured directly in `backend/tests/evia-enterprise-benchmark.test.ts` using deterministic generated RIFF/WAVE PCM fixtures (`en-IN`, `hi-en` Hinglish, `hi-IN` Hindi, SNR-degraded background noise, and overlapping dual-frequency speech). All latency and word-accuracy measurements come strictly from live test execution without invented baselines.
