# VINXA LIVE

**India-first AI Meeting Intelligence, Live Transcription, EVIA Evidence Copilot & Enterprise Governance.**

VINXA LIVE captures live meetings via WebSockets and browser/desktop microphones, performs speaker diarization and India-first NLP (Hindi, Indian English, Hinglish, Indian dates/deadlines, and automatic PII redaction for Aadhaar/PAN/UPI/phone/email), extracts decisions and action items, detects cross-meeting conflicts, and answers questions with verified transcript citations through **EVIA**.

---

## Project Structure

```text
vinxa-live/
├── apps/
│   ├── web/                  # React 19 + Vite 8 Command Centre web application
│   └── desktop/              # Tauri v2 desktop companion + offline sync queue
├── backend/
│   ├── app/
│   │   ├── api/              # REST router, OpenAPI 3.1 spec, WebSocket gateway
│   │   ├── ai/               # Summary, decision/action extraction, EVIA, conflicts
│   │   ├── core/             # Config, structured logger, errors, rate limiter
│   │   ├── models/           # SQLite (node:sqlite) connection & migration runner
│   │   ├── recording/        # Recording metadata & WAV/WebM upload storage
│   │   ├── schemas/          # Input validators
│   │   ├── security/         # scrypt hashing, HMAC JWT, RBAC & tenant isolation
│   │   └── speech/           # WAV codec, acoustic diarizer, PII redactor, Indian dates
│   ├── migrations/           # SQL schema migrations
│   ├── scripts/              # Demo workspace & audio fixture seeder
│   └── tests/                # Integration, security, speech benchmark tests
├── packages/
│   ├── shared-types/         # Shared TypeScript domain contracts
│   └── ui/                   # Design tokens & shared formatting utilities
├── infrastructure/
│   ├── ci/                   # GitHub Actions CI workflow
│   └── docker/               # Backend and Web Dockerfiles
├── docs/                     # Complete architecture, API, security, and test docs
├── scripts/                  # OpenAPI exporter, E2E runner, desktop build helper
├── .env.example              # Environment variable template (no real secrets)
└── docker-compose.yml        # Containerized deployment manifest
```

---

## Quick Start

### Prerequisites
- **Node.js** `>= 24.0.0` (uses built-in `node:sqlite` and native TypeScript execution)
- **npm** `>= 10.0.0`
- Optional for desktop native binary builds: **Rust / Cargo** + `tauri-cli`

### Setup & Run

```bash
cp .env.example .env
npm install
npm run seed:demo
npm run dev:backend
# In a second terminal:
npm run dev:web
```

- Web UI: `http://127.0.0.1:5173`
- Backend API: `http://127.0.0.1:4000`
- OpenAPI 3.1 JSON: `http://127.0.0.1:4000/api/v1/openapi.json`
- Demo credentials (after `npm run seed:demo`): `aarav@vinxalive.demo` / `DemoUser!2026`

### Verification Commands

```bash
npm run typecheck
npm run lint
npm run build
npm run test:backend
npm run test:frontend
npm --workspace=@vinxa/desktop test
npm run test:e2e
```

---

## Documentation Index

- [PRD](docs/PRD.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Database Schema](docs/DATABASE.md)
- [REST & WebSocket API](docs/API.md) | [OpenAPI JSON](docs/openapi.json)
- [Security](docs/SECURITY.md) | [Threat Model](docs/THREAT_MODEL.md) | [Privacy](docs/PRIVACY.md)
- [Development](docs/DEVELOPMENT.md) | [Testing](docs/TESTING.md) | [Deployment](docs/DEPLOYMENT.md)
- [Dependency Register](docs/DEPENDENCY_REGISTER.md)
- [Known Limitations](docs/KNOWN_LIMITATIONS.md) | [Roadmap](docs/ROADMAP.md)
