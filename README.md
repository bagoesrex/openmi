# OpenMi v2

Multi-account Xiaomi Global bootloader unlock quota automation daemon and operational dashboard, targeting `00:00:00.000 GMT+8` (`23:00:00.000 WIB` / `16:00:00.000 UTC`).

## Structure

- `backend/` — Bun + ElysiaJS + `bun:sqlite` (WAL) scheduler daemon, SNTP/RTT calibrator, QR SSO & manual token auth, SSE log stream, and redacted run diagnostics.
- `frontend/` — React 19 + Vite + Tailwind CSS v4 dashboard (deployed to Vercel via `vercel.json`).
- `docs/` — Protocol, auth, automation notes, and upstream reference (`docs/miunlocktool/`).
- `legacy/` — Read-only v1 archive.

## Features

- **Global Protocol Only**: Targets `https://sgp-api.buy.mi.com/bbs/api/global` (`okhttp/4.12.0`, `sid=18n_bbs_global`).
- **Account Auth**: Headless Xiaomi QR SSO login or manual `new_bbs_serviceToken` entry, with optional `http://`/`https://` proxy support per account.
- **Precision Scheduling**:
  - `T-60s`: Multi-sample SNTP sync (`time.google.com`, `time.cloudflare.com`, `pool.ntp.org`) with Cloudflare HTTP trace fallback.
  - `T-45s`: Direct and per-proxy warm RTT probing against `GET /bl-switch/value`.
  - `T-30s`: Parallel account pre-check (`EXPIRED`, `APPROVED`, `BLOCKED`, and `TOO_NEW` excluded; transient errors remain armed).
  - `T-15s`: Keep-alive connection pre-warm.
  - `T-5s`: Zero-I/O burst wave armed in memory (`adaptive`, `legacy_asia`, or `custom` offsets in `[55.0, 61.0]`).
- **Real-Condition Diagnostics**: Records per-shot jitter, RTT, estimated server arrival vs `00:00:00.000 GMT+8`, diagnosis hints, and token-redacted Markdown debug reports (`GET /api/runs/:id/report`).

## Quick Start

### Backend (VPS / Local)

Requires [Bun](https://bun.sh/) `v1.x+`.

```bash
cd backend
bun install
bun run dev
```

Production run:

```bash
cd backend
NODE_ENV=production \
MASTER_PASSWORD="your-strong-password-123" \
JWT_SECRET="your-strong-jwt-secret-123" \
PORT=3001 \
DB_PATH="openmi.sqlite" \
CORS_ORIGIN="https://your-dashboard.vercel.app" \
bun run start
```

> `NODE_ENV=production` rejects weak or default `MASTER_PASSWORD` / `JWT_SECRET` values (<12 characters, `admin`, or `openmi_dev_secret`).

### Frontend (Local / Vercel)

```bash
cd frontend
bun install
bun run dev
```

In development, Vite proxies `/api/*` to `http://localhost:3001`. For production (Vercel uses root `vercel.json`), set `VITE_API_BASE_URL` to your backend origin.

## Verification

```bash
cd backend && bun test && bunx tsc --noEmit
cd frontend && bun run lint && bun run build
```
