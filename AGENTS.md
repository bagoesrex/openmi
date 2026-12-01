# OpenMi v2 — Agent & Engineering Guide

**OpenMi v2** is a personal multi-account Xiaomi bootloader unlock quota automation daemon (`backend/`) and operational dashboard (`frontend/`), rewritten from scratch for **Global-only** execution (`https://sgp-api.buy.mi.com/bbs/api/global`) at **`00:00:00.000 GMT+8`** (`23:00:00.000 WIB` / `16:00:00.000 UTC`).

> `legacy/` is a read-only v1 archive. Do not modify or depend on it. `docs/miunlocktool/` is upstream reference material.

---

## Architecture & Tech Stack

- **Backend (`backend/`)**: Bun (`v1.x+`), ElysiaJS (`elysia`, `@elysiajs/jwt`, `@elysiajs/cors`), `bun:sqlite` (WAL mode, prepared statements), `bun:test`. Zero external runtime dependencies (uses Bun native `fetch`, `node:dgram`, `node:crypto`).
- **Frontend (`frontend/`)**: React 19, Vite, Tailwind CSS v4, Lucide React (deployed to Vercel; `vercel.json` at repo root).
- **Database**: Fresh `backend/openmi.sqlite` (`accounts`, `execution_runs`, `execution_logs`).

---

## Xiaomi Global Protocol Rules

- **Base URL**: `https://sgp-api.buy.mi.com/bbs/api/global` (no multi-region routing).
- **Required Headers**:
  - `User-Agent: okhttp/4.12.0`
  - `Accept-Encoding: gzip, deflate, br`
  - `Content-Type: application/json; charset=utf-8`
  - `Connection: keep-alive`
  - `Cookie: new_bbs_serviceToken=<normalizedToken>;versionCode=500411;versionName=5.4.11;deviceId=<40-hex-SHA1>;`
- **Token Normalization**: Trim whitespace and URL-encode raw tokens containing `+`/`/`/`=` without double-encoding existing `%`.
- **Defensive Parsing**: Never rely on raw `res.json()` against Xiaomi endpoints. Strip UTF-8 BOM, handle empty HTTP 200 bodies (`isStatusUnavailable = true`), unwrap double-encoded JSON strings, and fall back to regex extraction.
- **State Machine Critical Invariants**:
  - **`apply_result === 3` (`QUOTA_EXHAUSTED`)**: **NEVER** abort remaining burst shots in the wave! Early shots landing milliseconds before `00:00:00.000 GMT+8` hit yesterday's exhausted pool; later shots in the same burst can still succeed.
  - **`code === 100003`**: Provisional success — verify via `GET /user/bl-switch/state` (`resolveStatus()`). Only abort if `is_pass === 1` (`APPROVED`).
  - **Pre-check (`T-30s`)**: Exclude confirmed `EXPIRED` (`100004`/`10004`), `APPROVED` (`is_pass=1`), `BLOCKED` (`is_pass=4, button_state=2`), and `TOO_NEW` (`is_pass=4, button_state=3`). **Keep accounts armed on network/parse glitches.**
- **Auth Flows**: Headless **QR SSO** (`sid=18n_bbs_global`, isolated per-session `SimpleCookieJar`, HTTPS-only `xiaomi.com`/`mi.com` redirect guard) and **Manual Token** (`new_bbs_serviceToken`, optional `cUserId`).

---

## Precision Scheduler & Real-Condition Diagnostics

- **Calibration**: Multi-sample SNTP (`time.google.com`, `time.cloudflare.com`, `pool.ntp.org`) with HTTP trace fallback (`cloudflare.com/cdn-cgi/trace`), plus live RTT probing to `GET /bl-switch/value` (`warmRttMedianMs`, `oneWayMs`).
- **Timing Profiles**:
  - `adaptive` (default): `anchorSec = 60.000 - (oneWayMs / 1000)` with 5-shot spread `[-0.060, -0.015, +0.015, +0.055, +0.120]`.
  - `legacy_asia`: `[58.800, 59.100, 59.300, 59.500, 59.700, 59.900]`.
  - `custom`: sorted array in `[55.000, 61.000]` (max 10 shots).
- **Zero-I/O Hot Path**: Burst shots push telemetry into an in-memory array only; SQLite transactions (`execution_runs`, `execution_logs`) and SSE broadcasts happen after shots settle.
- **Diagnostics & Redaction**: Every run stores `ntpOffsetMs`, `rttMedianMs`, `oneWayMs`, per-shot `scheduledAtMs`/`firedAtMs`/`jitterMs`/`estServerArrivalMs`/`rawBodySnippet`, and `diagnosisHint`. Debug report exports (`GET /api/runs/:id/report`) and logs must redact `serviceToken`.

---

## Security & SSE Conventions

- `NODE_ENV=production` refuses weak or default `MASTER_PASSWORD` / `JWT_SECRET` (<12 chars or `admin`/`openmi_dev_secret`).
- All `/api/*` endpoints (except `/api/health` and `/api/auth/login`) require `Authorization: Bearer <JWT>`.
- `proxyUrl` supports `http://` and `https://` only (reject `socks5://` and malformed URLs).
- `GET /api/logs/stream` uses `Authorization: Bearer` (consumed via `fetch` SSE reader), `server?.timeout(request, 0)`, `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`, and emits `: ping\n\n` every 15s.

---

## Verification Commands

- Backend tests: `cd backend && bun test`
- Frontend lint & build: `cd frontend && bun run lint && bun run build`
