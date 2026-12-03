# VINXA LIVE — 4-Branch Team Split Plan

Repository: `https://github.com/CheenuSagar/Shyronix_tech`  
Target release branch: `main`

## Team Branch Ownership (Zero File Overlap)

| Branch | Owner Role | Module Scope | Merge Order |
| :--- | :--- | :--- | :---: |
| `Aryan-Mittal` | Lead / Core Platform & Security | Workspace manifests, `.gitignore`, `.env.example`, `packages/shared-types/`, DB & migrations, auth/RBAC/rate-limiter, HTTP router, OpenAPI, WebSocket gateway, `authService`, `auditService`, `appFactory`, `server.ts`, auth/tenant tests | **1st** |
| `Cheenu-Sagar` | Speech, Recording, EVIA AI & Governance Backend | `backend/app/recording/`, `backend/app/speech/` (WAV codec, STT, PII redaction, Indian dates), `backend/app/ai/` (EVIA RAG, summaries, conflicts), `backend/app/workers/`, `meetingService.ts`, `enterpriseService.ts`, `pdfExporter.ts`, `seed-demo.ts`, WAV fixture, speech/EVIA tests | **2nd** |
| `Khushi-Kumari` | Web Command Centre (Light Theme UI) | `packages/ui/`, `apps/web/` (Auth, Command Centre, Meeting Room with Consent/Tab-Audio/Live-STT/Highlights/PDF/Share, EVIA panel, Projects/Conflicts, Admin, Public Share View, frontend tests) | **3rd** |
| `Sadique` | Desktop, DevOps, E2E & Documentation | `apps/desktop/` (Tauri v2 + offline sync + tests), `infrastructure/` (Docker + CI), `docker-compose.yml`, `scripts/` (E2E, OpenAPI export, GitHub sync), `docs/` (all docs + `openapi.json`), `README.md` | **4th** |

## Automated Push & Merge Commands

1. Dry-run check:
   ```powershell
   node scripts/distribute-to-github.mjs --repo=OWNER/NEW_REPO --dry-run
   ```
2. Push all 4 parts (auto-creates missing branches from `main`):
   ```powershell
   $env:GITHUB_TOKEN = "ghp_your_token_here"
   node scripts/distribute-to-github.mjs --repo=OWNER/NEW_REPO --push
   ```
3. Open 4 Pull Requests and merge them cleanly into `main` in dependency order (`1 -> 4`):
   ```powershell
   node scripts/distribute-to-github.mjs --repo=OWNER/NEW_REPO --merge
   ```
