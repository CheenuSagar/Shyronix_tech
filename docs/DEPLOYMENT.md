# Deployment Guide — VINXA LIVE

## 1. Environment Configuration
Copy `.env.example` to `.env` and set strong random `JWT_SECRET` and `REFRESH_SECRET` values (>= 32 characters). Never commit `.env`.

## 2. Docker Compose Deployment
```bash
docker compose up --build -d
```
- Backend listens on `:4000` with persistent SQLite volume mounted at `/data/vinxa-live.db`.
- Web Nginx container serves `apps/web/dist` on `:5173` (port 80 inside container).

## 3. Bare-Metal / Node 24 Deployment
```bash
npm ci
npm run build
NODE_ENV=production node backend/app/server.ts
```
Serve `apps/web/dist` behind Nginx/Caddy and reverse-proxy `/api/*` and `/ws/*` to `http://127.0.0.1:4000` with WebSocket upgrade headers enabled.

## 4. Desktop Installer Build (Tauri v2)
On a machine with Rust (`rustup`), Cargo, and Tauri CLI installed:
```bash
npm run build
npm --workspace=@vinxa/desktop run build
```
Generates platform installers (`nsis`/`msi` on Windows, `dmg` on macOS, `deb`/`appimage` on Linux) per `apps/desktop/src-tauri/tauri.conf.json`.
