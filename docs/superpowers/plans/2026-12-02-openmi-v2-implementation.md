# OpenMi v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build OpenMi v2 from scratch on branch `rewrite`: a global-only, VPS-tuned Xiaomi bootloader unlock automation daemon (`backend/`) and React monitoring dashboard (`frontend/`) with adaptive spread-burst execution, QR SSO + manual token auth, and structured real-condition run diagnostics.

**Architecture:** A pure Bun + ElysiaJS + `bun:sqlite` (WAL) VPS daemon calibrates clock drift via multi-sample SNTP/HTTP, probes live RTT to `sgp-api.buy.mi.com`, runs non-destructive `T-30s` pre-checks and `T-15s` TLS pre-warming, and fires a Zero-I/O adaptive burst across `00:00:00.000 GMT+8` before flushing run telemetry (`execution_runs`, `execution_logs`) and SSE updates. A React 19 + Vite + Tailwind SPA deployed on Vercel connects via Bearer JWT + `fetch`-based SSE and provides QR SSO registration, dry-run/manual triggers, and one-click redacted debug reports.

**Tech Stack:** Bun v1.x+, ElysiaJS (`@elysiajs/jwt`, `@elysiajs/cors`), `bun:sqlite`, `bun:test`, React 19, Vite, Tailwind CSS v4, Lucide React.

**Spec:** `docs/superpowers/specs/2026-12-02-openmi-v2-design.md`

---

## Global Constraints

- **Runtime & Zero External Backend Deps:** 100% Bun native (`bun:sqlite`, `bun:test`, native `fetch`, `node:crypto`, `node:dgram`); backend dependencies strictly `elysia`, `@elysiajs/jwt`, `@elysiajs/cors`.
- **Global-Only Xiaomi Target:** `https://sgp-api.buy.mi.com/bbs/api/global` and SSO `sid=18n_bbs_global`, callback `https://sgp-api.buy.mi.com/bbs/api/global/user/login-back`. No multi-region (`ru-api`, `ams-api`, `new.c.mi.com`), no browser capture scripts, no ADB/Fastboot.
- **Security Hardening:** Production (`NODE_ENV=production`) refuses startup if `MASTER_PASSWORD` or `JWT_SECRET` is missing, default (`admin`/`openmi_dev_secret`), or <12 chars. All `/api/*` routes except `/api/health` and `/api/auth/login` require `Authorization: Bearer <JWT>`. QR redirects allow only HTTPS `(^|\.)(xiaomi\.com|mi\.com)$`. Never leak full `serviceToken` in logs or debug reports.
- **Proxy Scope:** `proxyUrl` supports `http://` and `https://` only (matching Bun native `fetch`); reject `socks5://` or invalid URLs at validation.
- **SSE Compatibility:** `GET /api/logs/stream` authenticates via `Authorization: Bearer` header, sets `server?.timeout(request, 0)`, `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`, and emits `: ping\n\n` every 15s.
- **Fresh Cutover:** `backend/openmi.sqlite` starts with a fresh schema; `legacy/` remains untouched as archive. Reuse `legacy/frontend/public/favicon.svg`.

## Review Focus

1. **`apply_result = 3` on early shot:** Must NOT abort remaining shots in the same burst window (owned by Task 3 & Task 5).
2. **Pre-check resilience & exclusions:** Network/parse failure at `T-30s` keeps account armed (`sessionValid` stays `1`), `100004`/`10004` marks `EXPIRED` and skips, `TOO_NEW` (`is_pass=4, button_state=3`) skips cleanly (owned by Task 5).
3. **Dirty Xiaomi responses:** HTTP 200 with empty body, UTF-8 BOM, double-encoded JSON string, or unconfirmed `code=100003` never throws unhandled JSON errors and falls back to `resolveStatus()` (owned by Task 3 & Task 5).
4. **Token encoding & proxy validation:** Tokens containing `+`/`/`/`=` are encoded once without double-encoding `%`; `socks5://` proxy URLs return HTTP 400 validation failure (owned by Task 3 & Task 6).
5. **Credential redaction:** `GET /api/runs/:id/report` and error logs mask `serviceToken` (only prefix/suffix shown) (owned by Task 5 & Task 6).

---

## File Structure Map

- **Root & Docs:** `AGENTS.md`, `vercel.json`, `docs/api-spec.md`, `docs/auth-guide.md`, `docs/automation-plan.md`, `docs/miunlocktool-analysis.md`
- **Backend Core (`backend/`):**
  - Config: `package.json`, `tsconfig.json`, `.env.example`, `openmi.service`
  - Domain & DB: `src/domain/types.ts`, `src/db/schema.ts`, `src/db/repository.ts`
  - Time & Latency: `src/services/time/ntp.ts`, `src/services/time/latency.ts`
  - Xiaomi Protocol: `src/services/xiaomi/parser.ts`, `src/services/xiaomi/state-machine.ts`, `src/services/xiaomi/burst.ts`, `src/services/xiaomi/client.ts`, `src/services/xiaomi/qr-auth.ts`
  - Runner & SSE: `src/services/broadcaster.ts`, `src/services/runs.ts`, `src/services/scheduler.ts`
  - HTTP API: `src/api/auth.ts`, `src/api/system.ts`, `src/api/accounts.ts`, `src/api/logs.ts`, `src/api/runs.ts`, `src/app.ts`, `src/index.ts`
  - Tests: `tests/db.test.ts`, `tests/time.test.ts`, `tests/xiaomi-protocol.test.ts`, `tests/qr-auth.test.ts`, `tests/scheduler.test.ts`, `tests/api.test.ts`
- **Frontend (`frontend/`):**
  - Config & Assets: `package.json`, `tsconfig.json`, `tsconfig.app.json`, `tsconfig.node.json`, `vite.config.ts`, `index.html`, `public/favicon.svg`, `src/index.css`
  - Lib & Hooks: `src/lib/api.ts`, `src/lib/types.ts`, `src/hooks/useAuth.ts`, `src/hooks/useSSE.ts`
  - UI Components: `src/components/LoginScreen.tsx`, `src/components/TopBar.tsx`, `src/components/AccountCard.tsx`, `src/components/AccountModal.tsx`, `src/components/ConsoleTabs.tsx`, `src/App.tsx`, `src/main.tsx`

---

### Task 1: Docs Sync (`AGENTS.md`, `docs/*.md`), Backend Scaffolding & SQLite Repository

**Files:**
- Create: `AGENTS.md`, `backend/package.json`, `backend/tsconfig.json`, `backend/.env.example`, `backend/openmi.service`, `backend/src/domain/types.ts`, `backend/src/db/schema.ts`, `backend/src/db/repository.ts`, `backend/tests/db.test.ts`
- Modify: `docs/api-spec.md`, `docs/auth-guide.md`, `docs/automation-plan.md`, `docs/miunlocktool-analysis.md`

**Interfaces:**
- Produces in `backend/src/domain/types.ts`:
  - `AccountStatus = "READY" | "BLOCKED" | "TOO_NEW" | "APPROVED" | "EXPIRED" | "UNKNOWN"`
  - `TimingMode = "adaptive" | "legacy_asia" | "custom"`
  - `RunTriggerType = "SCHEDULED" | "DRY_RUN" | "MANUAL_APPLY"`
  - `RunVerdict = "SUCCESS" | "QUOTA_EXHAUSTED" | "EXPIRED" | "BLOCKED" | "TOO_NEW" | "SKIPPED" | "NETWORK_ERROR" | "AMBIGUOUS"`
  - `Account`, `ShotTelemetry`, `ExecutionRun`, `ExecutionLog`
- Produces in `backend/src/db/schema.ts`: `initDatabase(dbPath: string): Database` (enables `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;` and executes DDL)
- Produces in `backend/src/db/repository.ts`:
  - `createAccountRepo(db): { getAll(), getEnabled(), getById(id), create(input), update(id, patch), delete(id) }`
  - `createRunRepo(db): { insert(run), getRecent(limit?), getById(id), clearAll() }`
  - `createLogRepo(db): { insert(entry), insertBatch(entries), getRecent(limit?), clearAll() }`

- [ ] **Step 1: Write root `AGENTS.md` and update `docs/api-spec.md`, `docs/auth-guide.md`, `docs/automation-plan.md`, `docs/miunlocktool-analysis.md`**

Align all docs strictly with `docs/superpowers/specs/2026-12-02-openmi-v2-design.md`: `sgp-api.buy.mi.com/bbs/api/global`, `okhttp/4.12.0`, `new_bbs_serviceToken` + `deviceId`, QR SSO + Manual Token (remove browser capture / multi-region / `new.c.mi.com` references), adaptive VPS burst, Zero-I/O hot path, and `execution_runs` diagnostics.

- [ ] **Step 2: Scaffold `backend/package.json`, `backend/tsconfig.json`, `backend/.env.example`, `backend/openmi.service`**

`backend/package.json` includes scripts `"dev": "bun --watch src/index.ts"`, `"start": "bun src/index.ts"`, `"test": "bun test"`, and deps `elysia`, `@elysiajs/jwt`, `@elysiajs/cors`, devDep `@types/bun`. Run `bun install` inside `backend/`.

- [ ] **Step 3: Write the failing DB test `backend/tests/db.test.ts`**

```ts
import { describe, expect, it } from "bun:test";
import { initDatabase } from "../src/db/schema";
import { createAccountRepo, createRunRepo, createLogRepo } from "../src/db/repository";

describe("OpenMi v2 SQLite Repositories", () => {
  it("initializes schema and supports accounts, runs with shotsJson, and batch logs", () => {
    const db = initDatabase(":memory:");
    const accounts = createAccountRepo(db);
    const runs = createRunRepo(db);
    const logs = createLogRepo(db);

    const acc = accounts.create({
      label: "Main",
      cUserId: null,
      serviceToken: "abc+def/ghi=",
      timingMode: "adaptive",
    });
    expect(acc.accountStatus).toBe("UNKNOWN");
    expect(acc.timingMode).toBe("adaptive");
    expect(acc.sessionValid).toBe(1);

    runs.insert({
      id: "run-1",
      accountId: acc.id,
      triggerType: "DRY_RUN",
      targetMidnightMs: 1796227200000,
      ntpOffsetMs: -4,
      ntpSource: "sntp:time.google.com",
      rttMedianMs: 12,
      oneWayMs: 6,
      timingMode: "adaptive",
      preCheckStatus: "READY",
      finalVerdict: "QUOTA_EXHAUSTED",
      diagnosisHint: "Arrived 10ms early",
      shots: [{
        seq: 1, deviceIdPrefix: "AABBCCDD", scheduledAtMs: 1000, firedAtMs: 1001,
        jitterMs: 1, completedAtMs: 1015, durationMs: 14, estServerArrivalMs: 1007,
        httpStatus: 200, apiCode: 0, applyResult: 3, outcome: "QUOTA_EXHAUSTED", rawBodySnippet: "{}"
      }],
      startedAt: 990,
      finishedAt: 1020,
    });

    const loaded = runs.getById("run-1");
    expect(loaded?.shots.length).toBe(1);
    expect(loaded?.shots[0].jitterMs).toBe(1);

    logs.insertBatch([
      { runId: "run-1", accountId: acc.id, timestamp: 1000, action: "BURST_SHOT", resultCode: 3, message: "Shot 1" },
      { runId: "run-1", accountId: acc.id, timestamp: 1010, action: "BURST_DONE", resultCode: 3, message: "Done" },
    ]);
    expect(logs.getRecent(10).length).toBe(2);
    logs.clearAll();
    expect(logs.getRecent(10).length).toBe(0);
  });
});
```

- [ ] **Step 4: Run test to verify it fails**

Run: `bun test tests/db.test.ts` (workdir `backend`)
Expected: FAIL with module not found.

- [ ] **Step 5: Implement `backend/src/domain/types.ts`, `backend/src/db/schema.ts`, and `backend/src/db/repository.ts`**

Use `crypto.randomUUID()` for `accounts.id`, `db.transaction(...)` for `insertBatch`, prepared statements (`db.prepare`), and explicit column mapping between snake_case SQL and camelCase TypeScript interfaces.

- [ ] **Step 6: Run test to verify it passes and commit**

Run: `bun test tests/db.test.ts` (workdir `backend`)
Expected: PASS

```bash
git add AGENTS.md docs/api-spec.md docs/auth-guide.md docs/automation-plan.md docs/miunlocktool-analysis.md backend/
git commit -m "docs,chore(backend): sync v2 docs and implement sqlite schema and repositories"
```

---

### Task 2: Precision Time Calibration & Latency Probing

**Files:**
- Create: `backend/src/services/time/ntp.ts`, `backend/src/services/time/latency.ts`, `backend/tests/time.test.ts`

**Interfaces:**
- Produces in `backend/src/services/time/ntp.ts`:
  - `export interface TimeState { offsetMs: number; source: string; lastSyncAt: number; sampleRttMs: number; }`
  - `buildSntpRequest(transmitMs: number): Uint8Array`
  - `parseSntpResponse(packet: Uint8Array, receiveMs: number, originateMs: number): { offsetMs: number; rttMs: number } | null`
  - `syncTime(options?: { sntpHosts?: string[]; sntpPort?: number; httpTraceUrl?: string; timeoutMs?: number }): Promise<TimeState>`
  - `getCalibratedNow(): number`
  - `getTimeState(): TimeState`
- Produces in `backend/src/services/time/latency.ts`:
  - `export interface LatencyState { coldConnectMs: number; warmRttMedianMs: number; oneWayMs: number; measuredAt: number; source: string; }`
  - `probeLatency(options?: { url?: string; samples?: number; proxy?: string | null; timeoutMs?: number }): Promise<LatencyState>`
  - `getLatencyState(): LatencyState`

- [ ] **Step 1: Write the failing test `backend/tests/time.test.ts`**

Test:
1. `buildSntpRequest` + `parseSntpResponse` computes exact `((t1 - t0) + (t2 - t3)) / 2` offset within ±1ms.
2. `syncTime` selects lowest-RTT / median sample when talking to a local UDP `Bun.udpSocket` mock SNTP server, and falls back to mocked `httpTraceUrl` when SNTP hosts fail/timeout.
3. `probeLatency` against a local `Bun.serve` endpoint discards cold sample #1, returns median of warm samples 2..N, and sets `oneWayMs = Math.max(2, Math.round(warmRttMedianMs / 2))`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/time.test.ts` (workdir `backend`)
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `backend/src/services/time/ntp.ts` and `backend/src/services/time/latency.ts`**

In `ntp.ts`, implement RFC 4330 48-byte SNTP via `node:dgram` (closing sockets in `finally`), taking 3 samples across `time.google.com`, `time.cloudflare.com`, `pool.ntp.org` (skip unreachable), picking median offset of lowest-RTT valid replies, and falling back to 5-sample `https://cloudflare.com/cdn-cgi/trace` -> `HEAD https://time.google.com`. In `latency.ts`, fire `samples` (default 4) sequential `GET` requests to `https://sgp-api.buy.mi.com/bbs/api/global/bl-switch/value` so sample 1 warms TLS and samples 2..N yield `warmRttMedianMs` (fallback `oneWayMs = 100` if all fail).

- [ ] **Step 4: Run test to verify it passes and commit**

Run: `bun test tests/time.test.ts` (workdir `backend`)
Expected: PASS

```bash
git add backend/src/services/time/ backend/tests/time.test.ts
git commit -m "feat(backend): implement SNTP/HTTP time calibration and sgp-api RTT prober"
```

---

### Task 3: Xiaomi Global API Client, Defensive Parser, State Machine & Burst Profiles

**Files:**
- Create: `backend/src/services/xiaomi/parser.ts`, `backend/src/services/xiaomi/state-machine.ts`, `backend/src/services/xiaomi/burst.ts`, `backend/src/services/xiaomi/client.ts`, `backend/tests/xiaomi-protocol.test.ts`

**Interfaces:**
- Consumes: `Account`, `AccountStatus`, `TimingMode` from `../../domain/types`
- Produces in `parser.ts`:
  - `export interface ParsedXiaomiResponse { raw: string; code: number | null; message: string; applyResult: number | null; isPass: number | null; buttonState: number | null; deadlineFormat: string | null; isStatusUnavailable: boolean; }`
  - `parseApiResponse(rawBody: string): ParsedXiaomiResponse`
- Produces in `state-machine.ts`:
  - `export interface AccountStatusEvaluation { status: AccountStatus; deadlineFormat: string | null; sessionValid: boolean; message: string; }`
  - `evaluateAccountStatus(parsed: ParsedXiaomiResponse): AccountStatusEvaluation`
  - `export type BurstAction = "SUCCESS" | "PROVISIONAL_100003" | "QUOTA_EXHAUSTED" | "EXPIRED" | "BLOCKED" | "TRANSIENT" | "RATE_LIMITED" | "AMBIGUOUS"`
  - `export interface BurstShotEvaluation { action: BurstAction; shouldAbortWave: boolean; needsStatusResolve: boolean; applyResult: number | null; apiCode: number | null; message: string; }`
  - `evaluateBurstShot(parsed: ParsedXiaomiResponse): BurstShotEvaluation`
- Produces in `burst.ts`:
  - `LEGACY_ASIA_TIMINGS = [58.8, 59.1, 59.3, 59.5, 59.7, 59.9]`
  - `ADAPTIVE_SPREAD_OFFSETS = [-0.06, -0.015, 0.015, 0.055, 0.12]`
  - `generateDeviceId(): string`
  - `resolveBurstOffsets(mode: TimingMode, oneWayMs: number, customTimings?: number[] | null): number[]`
- Produces in `client.ts`:
  - `validateProxyUrl(proxyUrl: string | null | undefined): string | null` (throws Error on `socks5://` or invalid URL)
  - `normalizeServiceToken(token: string): string`
  - `formatXiaomiHeaders(serviceToken: string, deviceId: string): Record<string, string>` (`User-Agent: okhttp/4.12.0`, `Cookie: new_bbs_serviceToken=...;versionCode=500411;versionName=5.4.11;deviceId=...;`)
  - `checkSwitchValue(options?: { timeoutMs?: number; proxy?: string | null; signal?: AbortSignal; baseUrl?: string }): Promise<{ httpStatus: number; rawBody: string }>`
  - `checkUserState(account: Pick<Account, "serviceToken" | "proxyUrl">, options?: { timeoutMs?: number; deviceId?: string; signal?: AbortSignal; baseUrl?: string }): Promise<{ httpStatus: number; rawBody: string; parsed: ParsedXiaomiResponse }>`
  - `applyBlAuth(account: Pick<Account, "serviceToken" | "proxyUrl">, options: { isRetry: boolean; deviceId: string; timeoutMs?: number; signal?: AbortSignal; baseUrl?: string }): Promise<{ httpStatus: number; rawBody: string; parsed: ParsedXiaomiResponse }>`

- [ ] **Step 1: Write the failing test `backend/tests/xiaomi-protocol.test.ts`**

Cover all Review Focus cases:
- `parseApiResponse`: strips `\uFEFF`, handles `""` (`isStatusUnavailable=true`), double-encoded `"\"{\\\"code\\\":0,\\\"data\\\":{\\\"apply_result\\\":1}}\""`, numeric `"0"`, and regex fallback `code=100004`.
- `evaluateAccountStatus`: `is_pass=4 & button_state=1` -> `READY`; `button_state=2` -> `BLOCKED`; `button_state=3` -> `TOO_NEW`; `is_pass=1` -> `APPROVED`; `code=100004` -> `EXPIRED`.
- `evaluateBurstShot`: `apply_result=3` -> `shouldAbortWave=false` (Review Focus #1); `code=100003` -> `PROVISIONAL_100003` with `needsStatusResolve=true`, `shouldAbortWave=false`; `apply_result=1` -> `SUCCESS` with `shouldAbortWave=true`; `code=100001` or `apply_result=2|4` -> `BLOCKED` with `shouldAbortWave=true`; `code=100004` -> `EXPIRED` with `shouldAbortWave=true`; `isStatusUnavailable` -> `AMBIGUOUS` with `needsStatusResolve=true`, `shouldAbortWave=false`.
- `normalizeServiceToken`: `"abc+def/ghi="` -> `"abc%2Bdef%2Fghi%3D"`; already encoded `"abc%2Bdef"` stays `"abc%2Bdef"`.
- `validateProxyUrl`: `"http://127.0.0.1:8080"` passes; `"socks5://127.0.0.1:1080"` throws.
- `resolveBurstOffsets("adaptive", 10)` -> `[59.93, 59.975, 60.005, 60.045, 60.11]` (anchored at `60.000 - 0.010 = 59.990`).

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/xiaomi-protocol.test.ts` (workdir `backend`)
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `parser.ts`, `state-machine.ts`, `burst.ts`, and `client.ts`**

Keep `client.ts` reading `await res.text()` (never crashing on `res.json()`) and passing to `parseApiResponse`, returning `{ httpStatus, rawBody, parsed }`.

- [ ] **Step 4: Run test to verify it passes and commit**

Run: `bun test tests/xiaomi-protocol.test.ts` (workdir `backend`)
Expected: PASS

```bash
git add backend/src/services/xiaomi/ backend/tests/xiaomi-protocol.test.ts
git commit -m "feat(backend): implement xiaomi global client, defensive parser, state machine, and adaptive burst"
```

---

### Task 4: Headless Xiaomi QR SSO Service

**Files:**
- Create: `backend/src/services/xiaomi/qr-auth.ts`, `backend/tests/qr-auth.test.ts`

**Interfaces:**
- Produces in `qr-auth.ts`:
  - `QrSession { sessionId: string; qrUrl: string; loginUrl: string; timeout: number; createdAt: number }`
  - `QrPollStatus = "WAITING" | "SCANNED" | "SUCCESS" | "EXPIRED" | "ERROR"`
  - `QrPollResult { status: QrPollStatus; cUserId?: string; serviceToken?: string; error?: string }`
  - `SimpleCookieJar`
  - `QrAuthService` (`createSession(fetchFn?)`, `getSessionStatus(sessionId)`, `cancelSession(sessionId)`, `calculateClientSign(nonce, ssecurity)`)
  - `qrAuthService` singleton

- [ ] **Step 1: Write the failing test `backend/tests/qr-auth.test.ts`**

Test:
1. `calculateClientSign("123", "sec")` matches `encodeURIComponent(sha1("nonce=123&sec").base64)`.
2. `SimpleCookieJar` scopes cookies by domain/path and respects expiry.
3. With mocked `fetch` passed to `QrAuthService` (or dependency-injected): `createSession` strips `&&&START&&&`, long-poll handles `70016` -> `87001` -> `0`, `finalizeAuth` follows 302 redirect hops and extracts `new_bbs_serviceToken` + `cUserId`, and rejects non-Xiaomi redirect destinations (`https://evil.example/`).
4. Two concurrent sessions keep isolated cookie jars.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/qr-auth.test.ts` (workdir `backend`)
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `backend/src/services/xiaomi/qr-auth.ts`**

Port and clean up the hardened QR SSO service (isolated `SimpleCookieJar` per session, `xiaomiUrl` HTTPS + domain regex guard, `serviceLogin` fallback when `nonce`/`ssecurity`/`location` omitted from long-poll response, `setInterval(...).unref()` TTL cleanup). Accept an optional `fetchImpl` constructor parameter (default `globalThis.fetch`) for clean deterministic unit testing without touching network.

- [ ] **Step 4: Run test to verify it passes and commit**

Run: `bun test tests/qr-auth.test.ts` (workdir `backend`)
Expected: PASS

```bash
git add backend/src/services/xiaomi/qr-auth.ts backend/tests/qr-auth.test.ts
git commit -m "feat(backend): implement headless xiaomi QR SSO service with isolated cookie jars"
```

---

### Task 5: Precision Scheduler, Zero-I/O Burst Runner & Run Diagnostic Reports

**Files:**
- Create: `backend/src/services/broadcaster.ts`, `backend/src/services/runs.ts`, `backend/src/services/scheduler.ts`, `backend/tests/scheduler.test.ts`

**Interfaces:**
- Consumes: `createAccountRepo`, `createRunRepo`, `createLogRepo` (Task 1), `syncTime`, `getCalibratedNow`, `getTimeState` (Task 2), `probeLatency`, `getLatencyState` (Task 2), `checkSwitchValue`, `checkUserState`, `applyBlAuth`, `resolveBurstOffsets`, `generateDeviceId`, `evaluateAccountStatus`, `evaluateBurstShot` (Task 3)
- Produces in `broadcaster.ts`:
  - `logBroadcaster`: `subscribe(listener)`, `broadcast(log)`, `subscriberCount()`
- Produces in `runs.ts`:
  - `redactToken(token: string): string` (returns `len<=8 ? "***" : "${head4}...${tail4}"`)
  - `redactSecretText(text: string, tokens?: string[]): string`
  - `buildDiagnosisHint(verdict: RunVerdict, shots: ShotTelemetry[], targetMidnightMs: number): string`
  - `formatRunReportMarkdown(run: ExecutionRun, accountLabel?: string): string`
- Produces in `scheduler.ts`:
  - `getNextTargetMidnightMs(nowMs?: number): number` (`16:00:00.000 UTC` = `00:00:00.000 GMT+8`)
  - `executeAccountRun(params: { account, triggerType, targetMidnightMs, offsetsSec, baseMinuteMs, ntpState, latencyState, preCheckStatus?, accountRepo, runRepo, logRepo, baseUrl?, dryRun? }): Promise<ExecutionRun>`
  - `runSingleManualApply(account, accountRepo, runRepo, logRepo, baseUrl?): Promise<ExecutionRun>`
  - `startScheduler(db, options?): { stop(): void; getNextTargetMs(): number; triggerDryRun(accountId: string): Promise<ExecutionRun>; triggerApplyNow(accountId: string, mode?: "single" | "burst"): Promise<ExecutionRun> }`

- [ ] **Step 1: Write the failing test `backend/tests/scheduler.test.ts`**

Start a local `Bun.serve` mock Xiaomi server to test all critical behaviors without sleeping until 23:00:
1. **Early `apply_result=3` does NOT abort**: Mock returns `apply_result=3` on shot #1 and `apply_result=1` on shot #3 across 5 shots -> total HTTP requests sent to `/apply/bl-auth` is `3` (shots 4–5 aborted early), `finalVerdict === "SUCCESS"`.
2. **`100003` provisional success confirmed via `resolveStatus()`**: Mock returns `code=100003` on shot #1, `/user/bl-switch/state` returns `is_pass=1` -> `finalVerdict === "SUCCESS"`, remaining shots aborted.
3. **Empty HTTP 200 body fallback**: Mock returns `""` on `/apply/bl-auth`, `/user/bl-switch/state` returns `is_pass=4, button_state=1` -> `finalVerdict === "AMBIGUOUS"` (no JSON parse crash).
4. **Pre-check resilience**: Simulate `T-30s` `runPreCheck` where account A returns network 502 (stays armed, `sessionValid` stays `1`), account B returns `100004` (`EXPIRED`, excluded & `sessionValid=0`), account C returns `is_pass=4, button_state=3` (`TOO_NEW`, excluded & `SKIPPED` run logged).
5. **`formatRunReportMarkdown` redacts tokens**: `redactSecretText` / `formatRunReportMarkdown` never contains raw `serviceToken`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/scheduler.test.ts` (workdir `backend`)
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `broadcaster.ts`, `runs.ts`, and `scheduler.ts`**

Key rules inside `scheduler.ts`:
- Precision wait helper: `setTimeout` until `delayMs - 8`, then brief spin-check (`<= 8ms`) comparing `getCalibratedNow()` against `scheduledAtMs` (bounded to avoid blocking if `delayMs <= 0`).
- Zero-I/O during `executeAccountRun`: push `ShotTelemetry` into in-memory `shots[]`; only after `Promise.all` + `resolveStatus()` finishes, compute `finalVerdict` + `diagnosisHint`, insert `execution_runs` + `logRepo.insertBatch(...)` in one transaction, update `accounts`, and broadcast SSE logs.
- Outer scheduler loop wakes every `<=30s` checking `getCalibratedNow()` until `T-65s`, then steps cleanly through `T-60s` (`syncTime`), `T-45s` (`probeLatency`), `T-30s` (parallel `checkUserState` pre-check), `T-15s` (TLS pre-warm `checkSwitchValue`), and `T-5s` (arm burst waves).

- [ ] **Step 4: Run test to verify it passes and commit**

Run: `bun test tests/scheduler.test.ts` (workdir `backend`)
Expected: PASS

```bash
git add backend/src/services/broadcaster.ts backend/src/services/runs.ts backend/src/services/scheduler.ts backend/tests/scheduler.test.ts
git commit -m "feat(backend): implement zero-IO precision scheduler, burst runner, and diagnostic reports"
```

---

### Task 6: Elysia HTTP API, Auth, SSE Stream & Server Entrypoint

**Files:**
- Create: `backend/src/api/auth.ts`, `backend/src/api/system.ts`, `backend/src/api/accounts.ts`, `backend/src/api/logs.ts`, `backend/src/api/runs.ts`, `backend/src/app.ts`, `backend/src/index.ts`, `backend/tests/api.test.ts`

**Interfaces:**
- Consumes: `initDatabase`, repos, `time/*`, `qrAuthService`, `scheduler`, `logBroadcaster`, `runs.ts`
- Produces HTTP endpoints:
  - `GET /api/health`
  - `POST /api/auth/login`, `GET /api/auth/verify`
  - `GET /api/system/status`, `POST /api/system/probe`
  - `GET /api/accounts`, `POST /api/accounts`, `PUT /api/accounts/:id`, `DELETE /api/accounts/:id`
  - `POST /api/accounts/:id/test`, `POST /api/accounts/:id/test-burst`, `POST /api/accounts/:id/apply-now`
  - `POST /api/accounts/qr/session`, `GET /api/accounts/qr/session/:sessionId/status`, `DELETE /api/accounts/qr/session/:sessionId`
  - `GET /api/logs`, `DELETE /api/logs`, `GET /api/logs/stream`
  - `GET /api/runs`, `GET /api/runs/:id/report`, `DELETE /api/runs`

- [ ] **Step 1: Write the failing test `backend/tests/api.test.ts`**

Test:
1. `POST /api/auth/login` issues JWT; protected routes reject missing/invalid `Authorization` with `401`.
2. `POST /api/accounts` rejects `socks5://127.0.0.1:1080` with `400`, accepts valid `new_bbs_serviceToken` without `cUserId`, and returns sanitized account payload (or masked/safe representation; wait: edit form doesn't need raw token returned if cleared, or masked — let's ensure `GET /api/runs/:id/report` never contains raw `serviceToken`).
3. `POST /api/accounts/:id/test-burst` and `POST /api/accounts/:id/apply-now` work against mocked scheduler/controller and return `ExecutionRun`.
4. `GET /api/runs/:id/report` returns `{ run, markdown }` with redacted token.
5. `GET /api/logs/stream` returns `Content-Type: text/event-stream; charset=utf-8`, `X-Accel-Buffering: no`, and emits `: connected\n\n`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/api.test.ts` (workdir `backend`)
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `auth.ts`, `system.ts`, `accounts.ts`, `logs.ts`, `runs.ts`, `app.ts`, and `index.ts`**

Enforce `validateProductionAuthConfig()` in `index.ts` and `auth.ts` (rejecting weak secrets when `NODE_ENV=production`). In `logs.ts`, set `server?.timeout(request, 0)` and 15s `: ping\n\n` interval. In `accounts.ts`, validate `proxyUrl` via `validateProxyUrl`, normalize `customTimings` array `[55..61]`, and route `test-burst` / `apply-now` through the scheduler controller.

- [ ] **Step 4: Run full backend test suite and commit**

Run: `bun test` (workdir `backend`)
Expected: All test files pass (`db.test.ts`, `time.test.ts`, `xiaomi-protocol.test.ts`, `qr-auth.test.ts`, `scheduler.test.ts`, `api.test.ts`).

```bash
git add backend/src/api/ backend/src/app.ts backend/src/index.ts backend/tests/api.test.ts
git commit -m "feat(backend): implement Elysia REST API, JWT auth, SSE stream, and run report endpoints"
```

---

### Task 7: Frontend Dashboard (`frontend/`) & Vercel Config

**Files:**
- Create: `vercel.json`, `frontend/package.json`, `frontend/tsconfig.json`, `frontend/tsconfig.app.json`, `frontend/tsconfig.node.json`, `frontend/vite.config.ts`, `frontend/index.html`, `frontend/public/favicon.svg`, `frontend/src/index.css`, `frontend/src/lib/types.ts`, `frontend/src/lib/api.ts`, `frontend/src/hooks/useAuth.ts`, `frontend/src/hooks/useSSE.ts`, `frontend/src/components/LoginScreen.tsx`, `frontend/src/components/TopBar.tsx`, `frontend/src/components/AccountCard.tsx`, `frontend/src/components/AccountModal.tsx`, `frontend/src/components/ConsoleTabs.tsx`, `frontend/src/App.tsx`, `frontend/src/main.tsx`

**Interfaces:**
- Consumes: All backend REST + SSE endpoints from Task 6 via `VITE_API_BASE_URL` (default `http://localhost:3001`).

- [ ] **Step 1: Scaffold `frontend/` and copy `legacy/frontend/public/favicon.svg` + create root `vercel.json`**

Copy `legacy/frontend/public/favicon.svg` to `frontend/public/favicon.svg`. Set `vercel.json` at repo root (`buildCommand: "cd frontend && bun install && bun run build"`, `outputDirectory: "frontend/dist"`, SPA rewrite). Run `bun install` inside `frontend/`.

- [ ] **Step 2: Implement `src/lib/types.ts`, `src/lib/api.ts`, `src/hooks/useAuth.ts`, and `src/hooks/useSSE.ts`**

`useSSE.ts` uses authenticated `fetch` streaming (`Authorization: Bearer <token>`) with `AbortController` and exponential backoff reconnect, ignoring `: ping` / `: connected` comment lines.

- [ ] **Step 3: Implement UI components (`LoginScreen`, `TopBar`, `AccountCard`, `AccountModal`, `ConsoleTabs`, `App`)**

Include:
- `TopBar`: Live Beijing & WIB clock (calibrated via `/api/system/status` offset), countdown to `23:00:00 WIB`, VPS telemetry pill (`NTP offset`, `RTT median`, `oneWayMs`, **Re-Probe** button), SSE badge, Logout.
- `AccountCard`: Status badge (`READY`, `BLOCKED`, `TOO_NEW`, `APPROVED`, `EXPIRED`, `UNKNOWN`), `deadlineFormat`, timing profile + estimated arrival at server, Auto-Apply toggle, actions (`Test`, `Dry-Run Burst`, `Apply Now` with confirmation dialog, `Edit / Refresh QR`, `Delete`).
- `AccountModal`: **QR SSO** tab (primary, creates session -> polls status -> populates token & saves or refreshes existing account, cancels session on close) + **Manual Token** tab (`new_bbs_serviceToken`, optional `cUserId`, HTTP/HTTPS proxy URL, `adaptive | legacy_asia | custom` offsets).
- `ConsoleTabs`:
  - **Live Logs**: SSE stream with account filter + Clear button.
  - **Run Diagnostics**: List of recent `execution_runs` with verdict badge, auto-diagnosis hint, expandable per-shot table (`#seq`, `scheduled vs fired`, `jitterMs`, `durationMs`, `est. arrival vs midnight`, `HTTP/code/apply_result`), Clear button, and **"Copy Debug Report"** button (fetches `/api/runs/:id/report` and copies Markdown to clipboard).

- [ ] **Step 4: Lint, typecheck, build, and smoke-verify frontend + backend**

Run in `frontend`:
- `bun run lint` -> Expected: 0 errors
- `bun run build` -> Expected: `tsc -b && vite build` succeeds cleanly with `dist/` generated.
Run in `backend`:
- `bun test` -> Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add vercel.json frontend/
git commit -m "feat(frontend): implement v2 React dashboard with telemetry, QR SSO, and run diagnostics"
```

---

## Self-Review Checklist (Verified)

1. **Spec coverage:** Every requirement in `docs/superpowers/specs/2026-12-02-openmi-v2-design.md` maps directly to Tasks 1–7 (`AGENTS.md` + `docs/` sync, `global`-only protocol, SNTP/HTTP calibration + RTT prober, defensive parser + `resolveStatus()`, QR SSO + manual token, Zero-I/O adaptive burst scheduler, `execution_runs` + Markdown report export, React dashboard with `favicon.svg` + `vercel.json`).
2. **Step scan:** Every test step lists concrete assertions; every code step references exact file paths, signatures, and constants.
3. **Type consistency:** `AccountStatus`, `TimingMode`, `RunTriggerType`, `RunVerdict`, `ShotTelemetry`, `ExecutionRun`, `ExecutionLog`, `TimeState`, `LatencyState`, `ParsedXiaomiResponse` match across all Tasks.
4. **Review Focus:** All 5 failure modes (`apply_result=3` non-abort, `T-30s` pre-check error tolerance + `TOO_NEW`, dirty/empty HTTP 200 fallback, token encoding + `socks5://` rejection, token redaction in reports) have explicit tests in Tasks 3, 5, and 6.
5. **Proportion:** Concise plan focused on interfaces, decisions, and verification commands without duplicating full implementation code.
