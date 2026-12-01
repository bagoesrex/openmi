# OpenMi v2 — Full Rewrite Design Specification

**Date:** 2026-12-02  
**Branch:** `rewrite`  
**Status:** Draft (Pending Builder Check & User Approval)

---

## 1. Intent & Why

**OpenMi v2** is a ground-up rewrite of OpenMi (`legacy/`): a personal multi-account automation daemon (VPS) and monitoring dashboard (Vercel) that reserves daily Xiaomi bootloader unlock quotas at `00:00:00.000 GMT+8` (`23:00:00.000 WIB` / `16:00:00.000 UTC`).

### Why `legacy/` Failed & What v2 Fixes
Audit of `legacy/backend/` against `docs/miunlocktool/` and `reverse-engineering/` surfaced six root causes of nightly failures:
1. **Blocking pre-checks delayed T-0 burst**: `legacy` awaited `checkSwitchValue` and `checkUserState` sequentially inside the `T-10s`..`T-5s` window; any slow response pushed burst arming past `23:59:58.8`, causing all shots to fire late simultaneously.
2. **False-positive session invalidation**: `legacy` marked `sessionValid = 0` on *any* non-zero code or network glitch during `T-5s` pre-check, silently skipping the account at T-0.
3. **Home-PC timing offsets on a low-RTT VPS**: Fixed `58.8s–59.9s` offsets assume 150–500ms residential ping. From a Singapore VPS (5–30ms RTT to `sgp-api.buy.mi.com`), those requests arrive *before* `00:00:00.000 GMT+8`.
4. **Fragile single-sample HTTP time sync**: Hourly single-fetch Cloudflare trace + 24h `setTimeout` allowed clock and timer drift.
5. **Brittle response handling**: `res.json()` crashed on empty/non-JSON/quoted responses, lacked `resolveStatus()` fallback (`checkAccountStatus`), and did not distinguish `100001` / `100003` / `100004` or `is_pass=4, button_state=3` (`TOO_NEW`).
6. **Disk I/O & SSE inside the burst hot path + weak failure diagnostics**: Writing SQLite rows during the ~1.5s burst window added event-loop jitter, while logs lacked NTP offset, RTT, actual fire jitter, and arrival estimates needed to diagnose why a run missed.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Global-only protocol**: Target `https://sgp-api.buy.mi.com/bbs/api/global/...` and SSO `sid=18n_bbs_global`, matching `docs/miunlocktool/` empirical behavior.
- **VPS-optimized precision engine**: Multi-sample SNTP/HTTP time calibration, live RTT probing to `sgp-api.buy.mi.com`, adaptive burst window centered on server arrival at `00:00:00.000 GMT+8`, and Zero-I/O burst hot path.
- **Streamlined auth**: Headless **QR SSO** (primary) and **Manual Token** (`new_bbs_serviceToken`, optional `cUserId`) — no local browser capture scripts.
- **Actionable real-condition diagnostics**: Structured per-run & per-shot telemetry (`execution_runs`) with one-click **Copy Debug Report** (Markdown/JSON) in the dashboard so any failed run can be analyzed and tuned immediately.
- **Clean lightweight stack**: Bun + ElysiaJS + `bun:sqlite` (WAL) + SSE on VPS; React 19 + Vite + Tailwind CSS on Vercel (reusing `legacy/frontend/public/favicon.svg`).

### Non-Goals
- Multi-region routing (`ru-api`, `ams-api`, `new.c.mi.com`).
- Local device operations (`hyperos_bypass` ADB/logcat, Android USB-OTG Fastboot `ahaUnlock`).
- Multi-tenant public SaaS registration (remains single-tenant protected by `MASTER_PASSWORD` + JWT).
- Bypassing Xiaomi server-side account eligibility (`TOO_NEW` <30 days, `BLOCKED` cooldown, or permanent bans).

### Anti-Goals
- **No blind flooding**: Burst waves are strictly bounded (default 5 shots within ~250ms–1s around zero-hour), with immediate early-abort on confirmed `SUCCESS`, `EXPIRED`, or `BLOCKED`.
- **No external runtime dependencies**: No Node.js, Redis, Postgres, or Puppeteer/Playwright in production runtime.

---

## 3. Approaches Considered

- **Option A — Adaptive VPS Burst + Zero-I/O Hot Path + Buffered SSE *(Selected)***:
  Combines `miunlocktool`'s proven request format, QR SSO flow, defensive parser, and `resolveStatus()` with VPS-specific improvements: median SNTP/HTTP time sync, live RTT probe at `T-45s`, adaptive burst offsets centered on estimated server arrival (`60.000 - oneWayMs`), non-blocking pre-check (`T-30s`), in-memory shot telemetry flushed to SQLite/SSE post-burst, and structured `execution_runs` debug reports.
  *Trade-off*: Slightly more state coordination around run reports vs naive logging, in exchange for minimal burst jitter and complete post-mortem visibility.
- **Option B — Strict Port of `miunlocktool` Fixed Timings (`58.7..59.8`) + Inline Logging**:
  Simpler to build, but fails on low-RTT VPS deployments (<30ms ping arrives too early) and risks SQLite/SSE jitter during multi-account bursts.
- **Option C — Multi-Process Worker Architecture (API Process + Separate Scheduler Process)**:
  Separates HTTP/SSE from scheduler via IPC/WAL, adding deployment/IPC complexity unnecessary once burst hot-path I/O is deferred until after firing.

---

## 4. Constraints

- **Runtime**: Pure Bun (`v1.x+`), TypeScript strict mode, `bun:sqlite` prepared statements, `bun:test`.
- **Security**:
  - Production startup refuses weak/default `MASTER_PASSWORD` or `JWT_SECRET` (kept from `legacy` hardening).
  - Protected `/api/*` routes require `Authorization: Bearer <JWT>`. SSE (`GET /api/logs/stream`) authenticates via `Authorization` header (consumed by `fetch`-based `EventSource` reader, avoiding JWT in query logs).
  - SSRF guard on QR redirect chain (allow only `https:` hosts matching `(^|\.)(xiaomi\.com|mi\.com)$`).
  - Redact `serviceToken` and raw cookies from server console errors and public debug exports unless explicitly sanitized (`tokenPrefix...suffix`).
- **Reverse-Proxy / Vercel-to-VPS Compatibility**:
  - SSE stream must emit `: ping\n\n` every 15s, disable buffering (`X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`), and call `server?.timeout(request, 0)`.

---

## 5. System Architecture

### 5.1 Repository Layout (Target v2)
```
/
├── AGENTS.md                 # Authoritative v2 engineering & AI agent guide
├── docs/                     # Updated specs & miunlocktool reference
├── reverse-engineering/      # Decompiled APK notes (historical baseline)
├── legacy/                   # Archived v1 project (read-only reference)
├── backend/                  # Bun + ElysiaJS VPS daemon
│   ├── src/
│   │   ├── api/              # auth.ts, accounts.ts, logs.ts, runs.ts, system.ts
│   │   ├── db/               # schema.ts, repository.ts
│   │   ├── services/
│   │   │   ├── time/         # ntp.ts (SNTP + HTTP fallback), latency.ts
│   │   │   ├── xiaomi/       # client.ts, parser.ts, state-machine.ts, qr-auth.ts, burst.ts
│   │   │   ├── scheduler.ts  # Precision staging & zero-I/O burst runner
│   │   │   └── broadcaster.ts# SSE log & run-event broadcaster
│   │   ├── app.ts
│   │   └── index.ts
│   ├── tests/
│   └── openmi.service
└── frontend/                 # React 19 + Vite + Tailwind CSS (Vercel SPA)
    ├── public/favicon.svg    # Reused from legacy/frontend/public/favicon.svg
    └── src/
```

---

## 6. Xiaomi Global Protocol & Auth Design

### 6.1 Endpoints & Request Format
- **Base URL**: `https://sgp-api.buy.mi.com/bbs/api/global`
- **Headers** (aligned with `miunlocktool` `api_handler.py` & `XiaomiApiService.kt`):
  - `User-Agent: okhttp/4.12.0`
  - `Accept-Encoding: gzip, deflate, br`
  - `Content-Type: application/json; charset=utf-8`
  - `Connection: keep-alive`
  - `Cookie: new_bbs_serviceToken=<normalizedToken>;versionCode=500411;versionName=5.4.11;deviceId=<40-hex-SHA1>;`
- **Token Normalization**: Trim whitespace; URL-encode raw tokens containing `+` or `/` (`encodeURIComponent`), avoiding double-encoding if `%` is already present.
- **`POST /apply/bl-auth`**: Pre-baked body `{"is_retry":true}` for burst shots (and `{"is_retry":false}` supported when explicitly requested for single manual retry).
- **`GET /user/bl-switch/state`**: Used for eligibility checks, pre-check, and post-burst `resolveStatus()`.
- **`GET /bl-switch/value`**: Lightweight endpoint used for TLS pre-warm and HTTP RTT probing.

### 6.2 Defensive Response Parser & Unified State Machine
Port `XiaomiApiService.kt#parseApiResponse` + `ApplyScheduler.kt#resolveStatus` + `apply_result 1..7`:
1. **Parser**: Strip UTF-8 BOM, handle empty body (`isStatusUnavailable = true`), parse standard JSON, unwrap double-encoded JSON strings, handle plain numeric strings, and fallback regex for `code`, `apply_result`, `is_pass`, `button_state`, `deadline_format`.
2. **Account Status Mapping (`GET /user/bl-switch/state`)**:
   - `code === 100004 || code === 10004` -> `EXPIRED` (mark `sessionValid = 0`)
   - `is_pass === 1` -> `APPROVED` (extract `deadline_format`)
   - `is_pass === 4 && button_state === 1` -> `READY`
   - `is_pass === 4 && button_state === 2` -> `BLOCKED` (extract `deadline_format`)
   - `is_pass === 4 && button_state === 3` -> `TOO_NEW` (<30 days)
   - Otherwise -> `UNKNOWN`
3. **Burst Shot Handling (`POST /apply/bl-auth`)**:
   - **Success (`code === 0 && apply_result === 1`)**: `SUCCESS` -> abort remaining shots for this account -> run `checkAccountStatus` once to confirm/fetch deadline.
   - **Provisional Success (`code === 100003`)**: Do **not** blindly trust without verification; immediately run `resolveStatus()` (`checkAccountStatus`): if `APPROVED`, mark `SUCCESS` and abort remaining shots; if still `READY`, continue remaining burst shots and record `100003_UNCONFIRMED`.
   - **Empty/Unparseable HTTP 200 (`isStatusUnavailable`)**: After burst or immediately on final shot, run `resolveStatus()` to check if Xiaomi actually approved it (`APPROVED` -> `SUCCESS`).
   - **Token Expired (`code === 100004 || code === 10004`)**: Mark `sessionValid = 0`, abort remaining shots for this account.
   - **Hard Block / Account Limit (`apply_result === 2 || apply_result === 4 || code === 100001`)**: Abort remaining shots for this account.
   - **Daily Quota Exhausted (`apply_result === 3`)**: **CRITICAL**: Do **NOT** abort remaining shots in the current burst wave! Shots arriving slightly before `00:00:00.000 GMT+8` receive `apply_result = 3` from yesterday's exhausted pool; later shots milliseconds later can still win. Only classify the overall run as `QUOTA_EXHAUSTED` once all shots complete without `SUCCESS`.
   - **Transient (`apply_result === 5 | 7`)**: Continue remaining burst shots; if in single-shot manual mode, perform 1 immediate retry (`is_retry: true`).
   - **Rate Limit (`apply_result === 6`)**: Log rate limit; abort burst shots for this account to avoid IP escalation.

### 6.3 Authentication Flows (QR SSO + Manual Token)
- **QR SSO (`services/xiaomi/qr-auth.ts`)**:
  - `POST /api/accounts/qr/session` -> calls `https://account.xiaomi.com/longPolling/loginUrl?sid=18n_bbs_global&_json=false&callback=https%3A%2F%2Fsgp-api.buy.mi.com%2Fbbs%2Fapi%2Fglobal%2Fuser%2Flogin-back`, strips `&&&START&&&`, returns `{ sessionId, qrUrl, loginUrl, timeout }`.
  - Per-session isolated `SimpleCookieJar` + `AbortController` + TTL cleanup (300s/max 600s).
  - Background long-polling handles `70016` (`WAITING`), `87001` (`SCANNED`), and `0` -> computes `clientSign = encodeURIComponent(sha1("nonce=...&ssecurity").base64)`, falls back to `serviceLogin` if fields missing, follows up to 10 manual redirects within Xiaomi domains, extracts `new_bbs_serviceToken` (fallback `serviceToken`) and `cUserId`/`userId`.
  - **QR Account Save / Refresh**: Frontend can either create a new account or refresh token on an existing account directly from the QR result.
- **Manual Token**:
  - Accepts `label`, `new_bbs_serviceToken` (required), `cUserId` (optional, defaults to `"manual"` or extracted metadata if unknown), `proxyUrl`, `timingMode`, `customOffsetsMs`.

---

## 7. Precision Time, Latency Calibration & Scheduler Engine

### 7.1 Time Calibration (`services/time/ntp.ts`)
- **Primary**: Direct UDP SNTP (port 123, RFC 4330) querying `time.google.com`, `time.cloudflare.com`, `pool.ntp.org` (3–5 rapid samples, selecting median offset from lowest-RTT valid replies).
- **Fallback**: Multi-sample HTTP `https://cloudflare.com/cdn-cgi/trace` (5 samples, discarding highest/lowest, computing median `(serverTimeMs + rtt/2) - t3`) -> fallback `HEAD https://time.google.com`.
- Stores `{ offsetMs, source, lastSyncAt, sampleRttMs }`.

### 7.2 Latency Probing (`services/time/latency.ts`)
- Measures RTT to `sgp-api.buy.mi.com`:
  - 3–5 sequential `GET /bbs/api/global/bl-switch/value` requests on a warmed keep-alive connection (first request warms DNS/TLS; samples 2..N measure steady-state HTTP RTT).
  - Records `coldConnectMs` (sample 1) and `warmRttMedianMs` (median of warm samples).
  - Computes `oneWayMs = Math.max(2, Math.round(warmRttMedianMs / 2))`.

### 7.3 Burst Timing Profiles (`services/xiaomi/burst.ts`)
All burst timing is expressed relative to `T_midnight = 00:00:00.000 GMT+8` (`baseMinuteMs = T_midnight - 60_000`, so `60.000s` = exact midnight):
1. **`adaptive` *(Default — VPS Recommended)***:
   - `anchorSec = 60.000 - (oneWayMs / 1000)`
   - Default 5-shot spread around `anchorSec`: `[-0.060, -0.015, +0.015, +0.055, +0.120]` (configurable/bounded inside `[55.000, 60.800]`).
   - Example (Singapore VPS, `warmRtt = 10ms`, `oneWay = 5ms`): `anchor = 59.995s` -> fires at `59.935s, 59.980s, 60.010s, 60.050s, 60.115s` -> packets land across `23:59:59.940` to `00:00:00.120` GMT+8.
   - Example (High-latency proxy, `warmRtt = 240ms`, `oneWay = 120ms`): `anchor = 59.880s` -> fires at `59.820s..60.000s`.
2. **`legacy_asia` (`[58.800, 59.100, 59.300, 59.500, 59.700, 59.900]`)**: Fixed `miunlocktool` Asia preset for users wanting static home-style offsets.
3. **`custom`**: User-defined sorted array of second offsets in `[55.000, 61.000]` (max 10 shots to prevent anti-spam throttling).

### 7.4 Drift-Resistant Staging & Zero-I/O Hot Path (`services/scheduler.ts`)
- **Outer Loop**: Sleeps in <=30s chunks (no 24h drift-prone `setTimeout`), checking `getCalibratedNow()` until `T-65s`.
- **Staging Pipeline** (for enabled accounts with `sessionValid === 1`):
  - **`T-60s` (`22:59:00 WIB`)**: Force NTP re-sync (`ntp.sync()`).
  - **`T-45s` (`22:59:15 WIB`)**: Run RTT probe to `sgp-api.buy.mi.com` + snapshot `warmRttMedianMs` & `oneWayMs` (if account has `proxyUrl`, probe through proxy or fallback to direct RTT).
  - **`T-30s` (`22:59:30 WIB`)**: Parallel `checkUserState` across enabled accounts (3s timeout).
    - Confirmed `EXPIRED` (`100004`/`10004`) -> mark `sessionValid = 0`, log skip, and exclude.
    - Confirmed `APPROVED` (`is_pass === 1`) -> update status, log skip, and exclude.
    - Confirmed `BLOCKED` (`is_pass === 4 && button_state === 2`) -> update status/deadline, log skip, and exclude.
    - Confirmed `TOO_NEW` (`is_pass === 4 && button_state === 3`) -> update status, log skip, and exclude (prevents wasting burst shots or triggering IP rate limit `6`). *(Design call)*
    - **Network/parse error during pre-check -> log warning and KEEP account armed for T-0** (fixes legacy bug).
  - **`T-15s` (`22:59:45 WIB`)**: Fire parallel `GET /bl-switch/value` TLS pre-warm (per unique proxy + direct).
  - **`T-5s` (`22:59:55 WIB`)**: Arm burst shots for all armed accounts. Each shot records `scheduledAtMs` and awaits its delay; for the final `<8ms`, uses a brief precision spin-check (`<=8ms`) so timer jitter stays ~0–1ms.
- **Zero-I/O Hot Path**:
  - During the burst firing window, shots write **nothing** to SQLite or SSE; they only push structured shot telemetry objects into a pre-allocated in-memory array for the run.
  - Once all shots settle or early-abort triggers, the runner executes `resolveStatus()` if needed, updates account state, writes the `execution_runs` + `execution_logs` rows in a single SQLite transaction, and broadcasts the summary + shot events over SSE.

---

## 8. Database Schema (`bun:sqlite`, WAL Mode)

**Cutover Policy *(Design call)***: `backend/` initializes a fresh `openmi.sqlite` database; `legacy/backend/openmi.sqlite` is preserved untouched in `legacy/` without automatic schema migration.

1. **`accounts`**:
   - `id TEXT PRIMARY KEY`
   - `label TEXT NOT NULL`
   - `c_user_id TEXT` (nullable for manual token)
   - `service_token TEXT NOT NULL`
   - `proxy_url TEXT` (`http://` or `https://` only, matching Bun native `fetch` proxy support *(Design call)*)
   - `session_valid INTEGER DEFAULT 1`
   - `account_status TEXT DEFAULT 'UNKNOWN'` (`READY` | `BLOCKED` | `TOO_NEW` | `APPROVED` | `EXPIRED` | `UNKNOWN`)
   - `deadline_format TEXT`
   - `last_apply_result INTEGER`
   - `auto_apply_enabled INTEGER DEFAULT 1`
   - `timing_mode TEXT DEFAULT 'adaptive'` (`adaptive` | `legacy_asia` | `custom`)
   - `custom_timings TEXT` (JSON number array)
   - `created_at TEXT`, `updated_at TEXT`
2. **`execution_runs`** (Real-condition telemetry for debugging & improvement):
   - `id TEXT PRIMARY KEY`
   - `account_id TEXT` (nullable for system events, FK `ON DELETE CASCADE`)
   - `trigger_type TEXT NOT NULL` (`SCHEDULED` | `DRY_RUN` | `MANUAL_APPLY`)
   - `target_midnight_ms INTEGER NOT NULL`
   - `ntp_offset_ms INTEGER`
   - `ntp_source TEXT`
   - `rtt_median_ms INTEGER`
   - `one_way_ms INTEGER`
   - `timing_mode TEXT`
   - `pre_check_status TEXT`
   - `final_verdict TEXT NOT NULL` (`SUCCESS` | `QUOTA_EXHAUSTED` | `EXPIRED` | `BLOCKED` | `TOO_NEW` | `SKIPPED` | `NETWORK_ERROR` | `AMBIGUOUS`)
   - `diagnosis_hint TEXT` (auto-generated summary, e.g. `"All 5 shots arrived ~45ms before 00:00:00 (apply_result=3); shift +50ms"`)
   - `shots_json TEXT NOT NULL` (array of per-shot `{ seq, deviceIdPrefix, scheduledAtMs, firedAtMs, jitterMs, completedAtMs, durationMs, estServerArrivalMs, httpStatus, apiCode, applyResult, outcome, rawBodySnippet }`)
   - `started_at INTEGER NOT NULL`
   - `finished_at INTEGER NOT NULL`
3. **`execution_logs`**:
   - `id INTEGER PRIMARY KEY AUTOINCREMENT`
   - `run_id TEXT`
   - `account_id TEXT`
   - `timestamp INTEGER NOT NULL`
   - `action TEXT NOT NULL`
   - `result_code INTEGER`
   - `message TEXT`
   - `raw_payload TEXT`
   - `error_details TEXT`

---

## 9. API & Frontend Dashboard Design

### 9.1 Backend Endpoints
- **Auth**: `POST /api/auth/login`, `GET /api/auth/verify`
- **System Telemetry**:
  - `GET /api/system/status`: calibrated clock, `ntpOffsetMs`, `ntpSource`, `warmRttMedianMs`, `oneWayMs`, next target timestamp, active armed accounts count.
  - `POST /api/system/probe`: runs on-demand NTP sync + RTT probe to `sgp-api.buy.mi.com` and returns updated telemetry.
- **Accounts**:
  - `GET /api/accounts`, `POST /api/accounts`, `PUT /api/accounts/:id`, `DELETE /api/accounts/:id`
  - `POST /api/accounts/:id/test`: calls `checkUserState`, updates `account_status` + `deadline_format` + `session_valid`.
  - `POST /api/accounts/:id/test-burst`: dry-run simulation that runs a fresh RTT probe + TLS pre-warm, preserves the relative intervals of the account's configured offsets anchored to `now + 500ms` *(Design call — avoids 60s HTTP timeout while exercising the real precision timer)*, fires against `GET /user/bl-switch/state` (safe, does not consume `bl-auth`), and records + returns a `DRY_RUN` `execution_runs` report.
  - `POST /api/accounts/:id/apply-now`: accepts optional `{ mode?: "single" | "burst" }` (defaults to `"single"`: immediate `POST /apply/bl-auth` with `{"is_retry":false}` + up to 1 retry on `apply_result` `5 | 7`, plus `resolveStatus()`), records a `MANUAL_APPLY` `execution_runs` report *(Design call)*.
- **QR SSO**:
  - `POST /api/accounts/qr/session`, `GET /api/accounts/qr/session/:sessionId/status`, `DELETE /api/accounts/qr/session/:sessionId`
- **Logs & Run Diagnostics**:
  - `GET /api/logs`, `DELETE /api/logs`, `GET /api/logs/stream` (SSE with 15s `: ping` keepalive)
  - `GET /api/runs` (recent runs), `GET /api/runs/:id/report` (returns structured JSON + formatted Markdown report ready to copy-paste for AI/developer analysis), `DELETE /api/runs`

### 9.2 Frontend Dashboard (Vercel SPA)
- **Visual Direction**: Clean operational console using `favicon.svg` from `legacy/frontend/public/favicon.svg`.
- **Top Bar**: Synchronized Beijing/WIB clock, live countdown to `23:00:00 WIB`, VPS telemetry pill (`NTP offset`, `RTT to sgp-api`, **Re-Probe** button), SSE status badge.
- **Accounts Panel**:
  - Account card: label, status badge (`READY`, `BLOCKED`, `TOO_NEW`, `APPROVED`, `EXPIRED`), deadline if any, timing mode (`Adaptive (+5ms est. arrival)` / `Legacy Asia` / `Custom`), auto-apply toggle, actions (`Test Status`, `Dry-Run Burst`, `Apply Now` with confirmation prompt, `Edit / Refresh QR`, `Delete`).
  - Account Modal: **QR Login** tab (primary, supports creating new or refreshing existing account) + **Manual Token** tab (`new_bbs_serviceToken` + optional `cUserId`, HTTP/HTTPS proxy URL, timing mode).
- **Live Console & Run Diagnostics Panel**:
  - Tab 1: **Live Log Stream** (SSE, filterable by account, clear button).
  - Tab 2: **Run Reports (Real Condition)** — lists recent scheduled, manual & dry-run bursts with verdict badge, per-shot timeline table (`#seq`, `scheduled vs fired`, `jitter`, `RTT`, `est. server arrival relative to 00:00:00.000`, `HTTP/code/apply_result`), auto-diagnosis hint, and **"Copy Debug Report"** button that copies a redacted Markdown diagnostic block to clipboard.

---

## 10. Documentation Sync Plan

Upon design approval, update repository documentation before/alongside implementation:
- Create root `AGENTS.md` (v2 architecture, global-only endpoints, precision scheduler rules, `execution_runs` diagnostic standards, Bun/Elysia/SSE conventions).
- Update `docs/api-spec.md`, `docs/auth-guide.md`, `docs/automation-plan.md`, and `docs/miunlocktool-analysis.md` to match OpenMi v2 (`sgp-api.buy.mi.com/bbs/api/global`, `okhttp/4.12.0`, QR SSO + Manual Token, Adaptive VPS Burst).

---

## 11. What's Left to the Builder

- Exact SQLite migration/schema helper implementation and prepared statement wrappers.
- Exact UI component breakdown, modal state hooks, and Tailwind styling details.
- Exact systemd (`openmi.service`) and Vercel deployment (`vercel.json`) file contents.
- Mock Xiaomi HTTP/SNTP test harness details in `backend/tests/`.
