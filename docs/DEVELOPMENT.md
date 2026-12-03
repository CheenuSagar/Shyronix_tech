# Development Guide — VINXA LIVE

## Local Development Workflow
1. Install Node.js `>= 24.0.0`.
2. Run `npm install`.
3. Copy `.env.example` to `.env`.
4. Seed demo workspace and backup WAV fixture: `npm run seed:demo`.
5. Start backend watch server: `npm run dev:backend`.
6. Start Vite web dev server: `npm run dev:web`.

## Git Branching & Integration Workflow
- `main`: Stable release branch; only merges tested integration builds from `develop`.
- `develop`: Integration branch.
- Feature branches: `feature/auth`, `feature/dashboard`, `feature/recording`, `feature/transcription`, `feature/meeting-intelligence`, `feature/evia`, `feature/privacy`, `feature/enterprise`, `feature/desktop`.
- Merge checklist: defined API contract in `docs/openapi.json`, passing `npm run typecheck`, `npm run lint`, `npm run build`, `npm test`, and `npm run test:e2e`.
