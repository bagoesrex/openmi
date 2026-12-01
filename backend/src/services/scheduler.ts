import type { Database } from "bun:sqlite";
import type {
  Account,
  ExecutionRun,
  NewExecutionLog,
  RunTriggerType,
  RunVerdict,
  ShotTelemetry,
} from "../domain/types";
import type { createAccountRepo, createLogRepo, createRunRepo } from "../db/repository";
import { logBroadcaster } from "./broadcaster";
import { buildDiagnosisHint, redactSecretText } from "./runs";
import { getLatencyState, probeLatency, type LatencyState } from "./time/latency";
import { getCalibratedNow, getTimeState, syncTime, type TimeState } from "./time/ntp";
import { generateDeviceId, resolveBurstOffsets } from "./xiaomi/burst";
import { applyBlAuth, checkSwitchValue, checkUserState } from "./xiaomi/client";
import { evaluateAccountStatus, evaluateBurstShot } from "./xiaomi/state-machine";

type AccountRepo = ReturnType<typeof createAccountRepo>;
type RunRepo = ReturnType<typeof createRunRepo>;
type LogRepo = ReturnType<typeof createLogRepo>;

export function getNextTargetMidnightMs(nowMs: number = getCalibratedNow()): number {
  // 00:00:00.000 GMT+8 === 16:00:00.000 UTC
  const d = new Date(nowMs);
  const candidate = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    16,
    0,
    0,
    0
  );
  return nowMs >= candidate ? candidate + 86_400_000 : candidate;
}

async function waitUntilTimestamp(
  targetMs: number,
  nowFn: () => number,
  signal?: AbortSignal
): Promise<boolean> {
  while (!signal?.aborted) {
    const remaining = targetMs - nowFn();
    if (remaining <= 14) break;
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, remaining - 8);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  if (signal?.aborted) return false;

  // Bounded precision spin-check for the final <=14ms
  const spinDeadline = performance.now() + 25;
  while (!signal?.aborted && nowFn() < targetMs && performance.now() < spinDeadline) {
    // tight spin for sub-ms timer accuracy
  }
  return !signal?.aborted;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function persistRunAndLogs(
  run: ExecutionRun,
  logs: NewExecutionLog[],
  runRepo: RunRepo,
  logRepo: LogRepo,
  db?: Database
): void {
  const write = () => {
    runRepo.insert(run);
    return logRepo.insertBatch(logs);
  };
  const inserted = db ? db.transaction(write)() : write();
  for (const log of inserted) {
    logBroadcaster.broadcast(log);
  }
}

export async function executeAccountRun(params: {
  account: Account;
  triggerType: RunTriggerType;
  targetMidnightMs: number;
  offsetsSec: number[];
  baseMinuteMs: number;
  ntpState: TimeState;
  latencyState: LatencyState;
  preCheckStatus?: string | null;
  accountRepo: AccountRepo;
  runRepo: RunRepo;
  logRepo: LogRepo;
  db?: Database;
  baseUrl?: string;
  dryRun?: boolean;
}): Promise<ExecutionRun> {
  const {
    account,
    triggerType,
    targetMidnightMs,
    offsetsSec,
    baseMinuteMs,
    ntpState,
    latencyState,
    accountRepo,
    runRepo,
    logRepo,
    db,
    baseUrl,
    dryRun = false,
  } = params;

  const nowFn = () => Date.now() + ntpState.offsetMs;
  const startedAt = nowFn();
  const runId = crypto.randomUUID();
  const abortController = new AbortController();
  const shots: ShotTelemetry[] = [];

  let confirmedVerdict: RunVerdict | null = null;
  let confirmedDeadline: string | null = account.deadlineFormat;
  let needsStatusResolve = false;
  let sawQuotaExhausted = false;
  let sawExpired = false;
  let sawBlocked = false;
  let lastApplyResult: number | null = account.lastApplyResult;

  const shotPromises = offsetsSec.map(async (offsetSec, idx) => {
    const seq = idx + 1;
    const scheduledAtMs = Math.round(baseMinuteMs + offsetSec * 1000);
    const shouldFire = await waitUntilTimestamp(scheduledAtMs, nowFn, abortController.signal);
    if (!shouldFire) return;

    const firedAtMs = nowFn();
    const jitterMs = firedAtMs - scheduledAtMs;
    const deviceId = generateDeviceId();

    try {
      if (dryRun) {
        const res = await checkUserState(account, {
          deviceId,
          timeoutMs: 4000,
          signal: abortController.signal,
          baseUrl,
        });
        const completedAtMs = nowFn();
        const ev = evaluateAccountStatus(res.parsed);
        shots.push({
          seq,
          deviceIdPrefix: deviceId.slice(0, 8),
          scheduledAtMs,
          firedAtMs,
          jitterMs,
          completedAtMs,
          durationMs: Math.max(0, completedAtMs - firedAtMs),
          estServerArrivalMs: firedAtMs + latencyState.oneWayMs,
          httpStatus: res.httpStatus,
          apiCode: res.parsed.code,
          applyResult: null,
          outcome: `DRY_RUN_${ev.status}`,
          rawBodySnippet: redactSecretText(res.rawBody.slice(0, 200), [account.serviceToken]),
        });
        return;
      }

      const res = await applyBlAuth(account, {
        isRetry: true,
        deviceId,
        timeoutMs: 5000,
        signal: abortController.signal,
        baseUrl,
      });
      const completedAtMs = nowFn();
      const ev = evaluateBurstShot(res.parsed);

      if (ev.applyResult !== null) {
        lastApplyResult = ev.applyResult;
      }

      shots.push({
        seq,
        deviceIdPrefix: deviceId.slice(0, 8),
        scheduledAtMs,
        firedAtMs,
        jitterMs,
        completedAtMs,
        durationMs: Math.max(0, completedAtMs - firedAtMs),
        estServerArrivalMs: firedAtMs + latencyState.oneWayMs,
        httpStatus: res.httpStatus,
        apiCode: ev.apiCode,
        applyResult: ev.applyResult,
        outcome: ev.action,
        rawBodySnippet: redactSecretText(res.rawBody.slice(0, 200), [account.serviceToken]),
      });

      if (ev.action === "SUCCESS") {
        confirmedVerdict = "SUCCESS";
        if (res.parsed.deadlineFormat) confirmedDeadline = res.parsed.deadlineFormat;
        abortController.abort("SUCCESS");
      } else if (ev.action === "EXPIRED") {
        sawExpired = true;
        confirmedVerdict = "EXPIRED";
        abortController.abort("EXPIRED");
      } else if (ev.action === "BLOCKED" || ev.action === "RATE_LIMITED") {
        sawBlocked = true;
        confirmedVerdict = "BLOCKED";
        if (res.parsed.deadlineFormat) confirmedDeadline = res.parsed.deadlineFormat;
        abortController.abort(ev.action);
      } else if (ev.action === "QUOTA_EXHAUSTED") {
        sawQuotaExhausted = true;
      } else if (ev.action === "PROVISIONAL_100003") {
        needsStatusResolve = true;
        try {
          const check = await checkUserState(account, {
            timeoutMs: 3000,
            deviceId: generateDeviceId(),
            baseUrl,
          });
          const st = evaluateAccountStatus(check.parsed);
          if (st.status === "APPROVED") {
            confirmedVerdict = "SUCCESS";
            confirmedDeadline = st.deadlineFormat;
            abortController.abort("SUCCESS");
          }
        } catch {
          // keep wave moving
        }
      } else if (ev.needsStatusResolve) {
        needsStatusResolve = true;
      }
    } catch (err) {
      if (abortController.signal.aborted) return;
      const completedAtMs = nowFn();
      const msg = err instanceof Error ? err.message : "Network failure";
      shots.push({
        seq,
        deviceIdPrefix: deviceId.slice(0, 8),
        scheduledAtMs,
        firedAtMs,
        jitterMs,
        completedAtMs,
        durationMs: Math.max(0, completedAtMs - firedAtMs),
        estServerArrivalMs: firedAtMs + latencyState.oneWayMs,
        httpStatus: 0,
        apiCode: null,
        applyResult: null,
        outcome: "NETWORK_ERROR",
        rawBodySnippet: redactSecretText(msg.slice(0, 200), [account.serviceToken]),
      });
    }
  });

  await Promise.all(shotPromises);
  shots.sort((a, b) => a.seq - b.seq);

  if (!dryRun && !confirmedVerdict && needsStatusResolve) {
    try {
      const resolved = await checkUserState(account, {
        timeoutMs: 3500,
        deviceId: generateDeviceId(),
        baseUrl,
      });
      const st = evaluateAccountStatus(resolved.parsed);
      if (st.status === "APPROVED") {
        confirmedVerdict = "SUCCESS";
        confirmedDeadline = st.deadlineFormat;
      } else if (st.status === "EXPIRED") {
        confirmedVerdict = "EXPIRED";
      } else if (st.status === "BLOCKED") {
        confirmedVerdict = "BLOCKED";
        confirmedDeadline = st.deadlineFormat;
      }
    } catch {
      // leave as ambiguous/quota
    }
  }

  if (!dryRun && confirmedVerdict === "SUCCESS" && !confirmedDeadline) {
    try {
      const resolved = await checkUserState(account, {
        timeoutMs: 3000,
        deviceId: generateDeviceId(),
        baseUrl,
      });
      const st = evaluateAccountStatus(resolved.parsed);
      if (st.deadlineFormat) confirmedDeadline = st.deadlineFormat;
    } catch {
      // deadline lookup is best-effort
    }
  }

  let finalVerdict: RunVerdict;
  if (dryRun) {
    finalVerdict =
      shots.length > 0 && shots.every((s) => s.httpStatus === 0) ? "NETWORK_ERROR" : "SUCCESS";
  } else if (confirmedVerdict) {
    finalVerdict = confirmedVerdict;
  } else if (sawExpired) {
    finalVerdict = "EXPIRED";
  } else if (sawBlocked) {
    finalVerdict = "BLOCKED";
  } else if (sawQuotaExhausted) {
    finalVerdict = "QUOTA_EXHAUSTED";
  } else if (shots.length > 0 && shots.every((s) => s.httpStatus === 0)) {
    finalVerdict = "NETWORK_ERROR";
  } else {
    finalVerdict = "AMBIGUOUS";
  }

  if (!dryRun) {
    if (finalVerdict === "SUCCESS") {
      accountRepo.update(account.id, {
        accountStatus: "APPROVED",
        deadlineFormat: confirmedDeadline,
        lastApplyResult: 1,
      });
    } else if (finalVerdict === "EXPIRED") {
      accountRepo.update(account.id, {
        sessionValid: 0,
        accountStatus: "EXPIRED",
      });
    } else if (finalVerdict === "BLOCKED") {
      accountRepo.update(account.id, {
        accountStatus: "BLOCKED",
        deadlineFormat: confirmedDeadline,
        lastApplyResult,
      });
    } else if (lastApplyResult !== null) {
      accountRepo.update(account.id, { lastApplyResult });
    }
  }

  const finishedAt = nowFn();
  const diagnosisHint = dryRun
    ? `Dry-run completed across ${shots.length} shot(s) against user/bl-switch/state (avg RTT ${Math.round(
        shots.reduce((a, b) => a + b.durationMs, 0) / Math.max(1, shots.length)
      )}ms).`
    : buildDiagnosisHint(finalVerdict, shots, targetMidnightMs);

  const run: ExecutionRun = {
    id: runId,
    accountId: account.id,
    triggerType,
    targetMidnightMs,
    ntpOffsetMs: ntpState.offsetMs,
    ntpSource: ntpState.source,
    rttMedianMs: latencyState.warmRttMedianMs,
    oneWayMs: latencyState.oneWayMs,
    timingMode: account.timingMode,
    preCheckStatus: params.preCheckStatus ?? account.accountStatus,
    finalVerdict,
    diagnosisHint,
    shots,
    startedAt,
    finishedAt,
  };

  const logs: NewExecutionLog[] = [
    ...shots.map((s) => ({
      runId,
      accountId: account.id,
      timestamp: s.firedAtMs,
      action: dryRun ? "DRY_RUN_SHOT" : "BURST_SHOT",
      resultCode: s.applyResult ?? s.apiCode,
      message: `[${account.label}] #${s.seq} ${s.outcome} (jitter ${s.jitterMs}ms, rtt ${s.durationMs}ms, http ${s.httpStatus})`,
      rawPayload: s.rawBodySnippet,
      errorDetails: s.httpStatus === 0 ? s.rawBodySnippet : null,
    })),
    {
      runId,
      accountId: account.id,
      timestamp: finishedAt,
      action: dryRun ? "DRY_RUN_DONE" : "RUN_DONE",
      resultCode: lastApplyResult,
      message: `[${account.label}] ${triggerType} -> ${finalVerdict}: ${diagnosisHint}`,
      rawPayload: null,
      errorDetails: null,
    },
  ];

  persistRunAndLogs(run, logs, runRepo, logRepo, db);
  return run;
}

export async function runPreCheck(
  accounts: Account[],
  accountRepo: AccountRepo,
  runRepo: RunRepo,
  logRepo: LogRepo,
  options: {
    targetMidnightMs: number;
    ntpState: TimeState;
    latencyState: LatencyState;
    db?: Database;
    baseUrl?: string;
  }
): Promise<Account[]> {
  const armed: Account[] = [];
  const logs: NewExecutionLog[] = [];

  await Promise.all(
    accounts.map(async (acc) => {
      try {
        const res = await checkUserState(acc, {
          timeoutMs: 3000,
          deviceId: generateDeviceId(),
          baseUrl: options.baseUrl,
        });
        if (res.httpStatus < 200 || res.httpStatus >= 300 || res.parsed.isStatusUnavailable) {
          // Keep armed on transient server/parse errors
          armed.push(acc);
          logs.push({
            accountId: acc.id,
            timestamp: Date.now(),
            action: "PRE_CHECK_WARN",
            resultCode: res.httpStatus,
            message: `[${acc.label}] Pre-check ambiguous/HTTP ${res.httpStatus}; keeping account armed`,
            rawPayload: redactSecretText(res.rawBody.slice(0, 200), [acc.serviceToken]),
          });
          return;
        }

        const ev = evaluateAccountStatus(res.parsed);
        if (ev.status === "EXPIRED") {
          accountRepo.update(acc.id, { sessionValid: 0, accountStatus: "EXPIRED" });
          const skipRun: ExecutionRun = {
            id: crypto.randomUUID(),
            accountId: acc.id,
            triggerType: "SCHEDULED",
            targetMidnightMs: options.targetMidnightMs,
            ntpOffsetMs: options.ntpState.offsetMs,
            ntpSource: options.ntpState.source,
            rttMedianMs: options.latencyState.warmRttMedianMs,
            oneWayMs: options.latencyState.oneWayMs,
            timingMode: acc.timingMode,
            preCheckStatus: "EXPIRED",
            finalVerdict: "EXPIRED",
            diagnosisHint: "Skipped at T-30s pre-check: session expired (100004)",
            shots: [],
            startedAt: Date.now(),
            finishedAt: Date.now(),
          };
          persistRunAndLogs(
            skipRun,
            [{
              runId: skipRun.id,
              accountId: acc.id,
              timestamp: Date.now(),
              action: "PRE_CHECK_SKIP",
              resultCode: res.parsed.code,
              message: `[${acc.label}] Excluded at T-30s: EXPIRED`,
            }],
            runRepo,
            logRepo,
            options.db
          );
          return;
        }

        if (ev.status === "APPROVED" || ev.status === "BLOCKED" || ev.status === "TOO_NEW") {
          accountRepo.update(acc.id, {
            accountStatus: ev.status,
            deadlineFormat: ev.deadlineFormat,
          });
          const skipRun: ExecutionRun = {
            id: crypto.randomUUID(),
            accountId: acc.id,
            triggerType: "SCHEDULED",
            targetMidnightMs: options.targetMidnightMs,
            ntpOffsetMs: options.ntpState.offsetMs,
            ntpSource: options.ntpState.source,
            rttMedianMs: options.latencyState.warmRttMedianMs,
            oneWayMs: options.latencyState.oneWayMs,
            timingMode: acc.timingMode,
            preCheckStatus: ev.status,
            finalVerdict: ev.status === "APPROVED" ? "SUCCESS" : ev.status,
            diagnosisHint: `Excluded at T-30s pre-check: ${ev.message}`,
            shots: [],
            startedAt: Date.now(),
            finishedAt: Date.now(),
          };
          persistRunAndLogs(
            skipRun,
            [{
              runId: skipRun.id,
              accountId: acc.id,
              timestamp: Date.now(),
              action: "PRE_CHECK_SKIP",
              resultCode: res.parsed.code,
              message: `[${acc.label}] Excluded at T-30s: ${ev.status}`,
            }],
            runRepo,
            logRepo,
            options.db
          );
          return;
        }

        const updated = accountRepo.update(acc.id, {
          accountStatus: ev.status,
          deadlineFormat: ev.deadlineFormat,
        });
        armed.push(updated ?? acc);
        logs.push({
          accountId: acc.id,
          timestamp: Date.now(),
          action: "PRE_CHECK_OK",
          resultCode: 0,
          message: `[${acc.label}] Pre-check ${ev.status} — armed for T-0`,
        });
      } catch (err) {
        // Keep account armed on network errors
        armed.push(acc);
        const msg = redactSecretText(
          err instanceof Error ? err.message : "Pre-check network error",
          [acc.serviceToken]
        );
        logs.push({
          accountId: acc.id,
          timestamp: Date.now(),
          action: "PRE_CHECK_WARN",
          message: `[${acc.label}] Pre-check error (${msg}); keeping account armed`,
          errorDetails: msg,
        });
      }
    })
  );

  if (logs.length > 0) {
    const inserted = logRepo.insertBatch(logs);
    for (const l of inserted) logBroadcaster.broadcast(l);
  }
  return armed;
}

export async function runSingleManualApply(
  account: Account,
  accountRepo: AccountRepo,
  runRepo: RunRepo,
  logRepo: LogRepo,
  options?: { db?: Database; baseUrl?: string }
): Promise<ExecutionRun> {
  const ntpState = getTimeState();
  const latencyState = getLatencyState();
  const targetMidnightMs = getNextTargetMidnightMs();
  const startedAt = getCalibratedNow();
  const runId = crypto.randomUUID();
  const shots: ShotTelemetry[] = [];

  const attempt = async (seq: number, isRetry: boolean) => {
    const deviceId = generateDeviceId();
    const firedAtMs = getCalibratedNow();
    try {
      const res = await applyBlAuth(account, {
        isRetry,
        deviceId,
        timeoutMs: 5000,
        baseUrl: options?.baseUrl,
      });
      const completedAtMs = getCalibratedNow();
      const ev = evaluateBurstShot(res.parsed);
      shots.push({
        seq,
        deviceIdPrefix: deviceId.slice(0, 8),
        scheduledAtMs: firedAtMs,
        firedAtMs,
        jitterMs: 0,
        completedAtMs,
        durationMs: Math.max(0, completedAtMs - firedAtMs),
        estServerArrivalMs: firedAtMs + latencyState.oneWayMs,
        httpStatus: res.httpStatus,
        apiCode: ev.apiCode,
        applyResult: ev.applyResult,
        outcome: ev.action,
        rawBodySnippet: redactSecretText(res.rawBody.slice(0, 200), [account.serviceToken]),
      });
      return { res, ev };
    } catch (err) {
      const completedAtMs = getCalibratedNow();
      const msg = err instanceof Error ? err.message : "Network error";
      shots.push({
        seq,
        deviceIdPrefix: deviceId.slice(0, 8),
        scheduledAtMs: firedAtMs,
        firedAtMs,
        jitterMs: 0,
        completedAtMs,
        durationMs: Math.max(0, completedAtMs - firedAtMs),
        estServerArrivalMs: firedAtMs + latencyState.oneWayMs,
        httpStatus: 0,
        apiCode: null,
        applyResult: null,
        outcome: "NETWORK_ERROR",
        rawBodySnippet: redactSecretText(msg.slice(0, 200), [account.serviceToken]),
      });
      return null;
    }
  };

  let last = await attempt(1, false);
  if (last && last.ev.action === "TRANSIENT") {
    last = await attempt(2, true);
  }

  let verdict: RunVerdict = "AMBIGUOUS";
  let deadline = account.deadlineFormat;
  if (!last) {
    verdict = "NETWORK_ERROR";
  } else if (last.ev.action === "SUCCESS") {
    verdict = "SUCCESS";
    if (last.res.parsed.deadlineFormat) deadline = last.res.parsed.deadlineFormat;
    if (!deadline) {
      try {
        const check = await checkUserState(account, {
          timeoutMs: 3000,
          deviceId: generateDeviceId(),
          baseUrl: options?.baseUrl,
        });
        const st = evaluateAccountStatus(check.parsed);
        if (st.deadlineFormat) deadline = st.deadlineFormat;
      } catch {
        // deadline lookup is best-effort
      }
    }
    accountRepo.update(account.id, {
      accountStatus: "APPROVED",
      deadlineFormat: deadline,
      lastApplyResult: 1,
    });
  } else if (last.ev.action === "EXPIRED") {
    verdict = "EXPIRED";
    accountRepo.update(account.id, { sessionValid: 0, accountStatus: "EXPIRED" });
  } else if (last.ev.action === "BLOCKED" || last.ev.action === "RATE_LIMITED") {
    verdict = "BLOCKED";
    if (last.res.parsed.deadlineFormat) deadline = last.res.parsed.deadlineFormat;
    accountRepo.update(account.id, {
      accountStatus: "BLOCKED",
      deadlineFormat: deadline,
      lastApplyResult: last.ev.applyResult,
    });
  } else if (last.ev.needsStatusResolve) {
    try {
      const check = await checkUserState(account, {
        timeoutMs: 3500,
        deviceId: generateDeviceId(),
        baseUrl: options?.baseUrl,
      });
      const st = evaluateAccountStatus(check.parsed);
      if (st.status === "APPROVED") {
        verdict = "SUCCESS";
        accountRepo.update(account.id, {
          accountStatus: "APPROVED",
          deadlineFormat: st.deadlineFormat,
          lastApplyResult: 1,
        });
      } else if (st.status === "EXPIRED") {
        verdict = "EXPIRED";
        accountRepo.update(account.id, { sessionValid: 0, accountStatus: "EXPIRED" });
      } else if (st.status === "BLOCKED") {
        verdict = "BLOCKED";
        accountRepo.update(account.id, {
          accountStatus: "BLOCKED",
          deadlineFormat: st.deadlineFormat,
          lastApplyResult: last.ev.applyResult,
        });
      }
    } catch {
      // keep ambiguous
    }
  } else if (last.ev.action === "QUOTA_EXHAUSTED") {
    verdict = "QUOTA_EXHAUSTED";
    accountRepo.update(account.id, { lastApplyResult: 3 });
  }

  const finishedAt = getCalibratedNow();
  const diagnosisHint = buildDiagnosisHint(verdict, shots, targetMidnightMs);
  const run: ExecutionRun = {
    id: runId,
    accountId: account.id,
    triggerType: "MANUAL_APPLY",
    targetMidnightMs,
    ntpOffsetMs: ntpState.offsetMs,
    ntpSource: ntpState.source,
    rttMedianMs: latencyState.warmRttMedianMs,
    oneWayMs: latencyState.oneWayMs,
    timingMode: account.timingMode,
    preCheckStatus: account.accountStatus,
    finalVerdict: verdict,
    diagnosisHint,
    shots,
    startedAt,
    finishedAt,
  };

  persistRunAndLogs(
    run,
    [{
      runId,
      accountId: account.id,
      timestamp: finishedAt,
      action: "MANUAL_APPLY",
      resultCode: last?.ev.applyResult ?? last?.ev.apiCode ?? null,
      message: `[${account.label}] Manual apply -> ${verdict}`,
      rawPayload: shots[shots.length - 1]?.rawBodySnippet ?? null,
    }],
    runRepo,
    logRepo,
    options?.db
  );
  return run;
}

export interface SchedulerController {
  stop(): void;
  getNextTargetMs(): number;
  getArmedCount(): number;
  triggerDryRun(accountId: string): Promise<ExecutionRun>;
  triggerApplyNow(accountId: string, mode?: "single" | "burst"): Promise<ExecutionRun>;
}

export function startScheduler(
  db: Database,
  repos: { accountRepo: AccountRepo; runRepo: RunRepo; logRepo: LogRepo },
  options?: { baseUrl?: string; disableBackgroundLoop?: boolean }
): SchedulerController {
  let stopped = false;
  const stopController = new AbortController();
  let nextTargetMs = getNextTargetMidnightMs();
  const probeUrl = options?.baseUrl ? `${options.baseUrl}/bl-switch/value` : undefined;

  const preWarmConnections = async (accounts: Account[]) => {
    const proxies = new Set<string | null>([null]);
    for (const acc of accounts) {
      proxies.add(acc.proxyUrl ?? null);
    }
    await Promise.allSettled(
      [...proxies].map((proxy) =>
        checkSwitchValue({ proxy, timeoutMs: 3000, baseUrl: options?.baseUrl })
      )
    );
  };

  const loop = async () => {
    await syncTime().catch(() => null);
    await probeLatency({ url: probeUrl }).catch(() => null);

    while (!stopped) {
      nextTargetMs = getNextTargetMidnightMs();
      const now = getCalibratedNow();
      const msUntil = nextTargetMs - now;

      if (msUntil > 65_000) {
        await sleepAbortable(Math.min(30_000, msUntil - 64_000), stopController.signal);
        continue;
      }

      // T-60s: force NTP sync
      if (!(await waitUntilTimestamp(nextTargetMs - 60_000, getCalibratedNow, stopController.signal))) {
        break;
      }
      const ntpState = await syncTime();
      if (stopped) break;

      // T-45s: Direct + per-proxy RTT probe
      if (!(await waitUntilTimestamp(nextTargetMs - 45_000, getCalibratedNow, stopController.signal))) {
        break;
      }
      const latencyState = await probeLatency({ url: probeUrl });
      const proxyLatencies = new Map<string, LatencyState>();
      const uniqueProxies = [
        ...new Set(
          repos.accountRepo
            .getEnabled()
            .map((a) => a.proxyUrl)
            .filter((p): p is string => Boolean(p))
        ),
      ];
      await Promise.all(
        uniqueProxies.map(async (proxy) => {
          const res = await probeLatency({ url: probeUrl, proxy });
          proxyLatencies.set(proxy, res);
        })
      );
      if (stopped) break;

      // T-30s: Parallel pre-check
      if (!(await waitUntilTimestamp(nextTargetMs - 30_000, getCalibratedNow, stopController.signal))) {
        break;
      }
      const enabled = repos.accountRepo.getEnabled();
      if (enabled.length === 0) {
        await sleepAbortable(35_000, stopController.signal);
        continue;
      }
      const armed = await runPreCheck(enabled, repos.accountRepo, repos.runRepo, repos.logRepo, {
        targetMidnightMs: nextTargetMs,
        ntpState,
        latencyState,
        db,
        baseUrl: options?.baseUrl,
      });
      if (armed.length === 0) {
        await sleepAbortable(35_000, stopController.signal);
        continue;
      }

      // T-15s: TLS pre-warm
      if (!(await waitUntilTimestamp(nextTargetMs - 15_000, getCalibratedNow, stopController.signal))) {
        break;
      }
      await preWarmConnections(armed);
      if (stopped) break;

      // T-5s: Arm burst waves
      if (!(await waitUntilTimestamp(nextTargetMs - 5_000, getCalibratedNow, stopController.signal))) {
        break;
      }
      const baseMinuteMs = nextTargetMs - 60_000;
      await Promise.all(
        armed.map((acc) => {
          const accLatency = acc.proxyUrl
            ? (proxyLatencies.get(acc.proxyUrl) ?? latencyState)
            : latencyState;
          return executeAccountRun({
            account: acc,
            triggerType: "SCHEDULED",
            targetMidnightMs: nextTargetMs,
            offsetsSec: resolveBurstOffsets(acc.timingMode, accLatency.oneWayMs, acc.customTimings),
            baseMinuteMs,
            ntpState,
            latencyState: accLatency,
            preCheckStatus: acc.accountStatus,
            accountRepo: repos.accountRepo,
            runRepo: repos.runRepo,
            logRepo: repos.logRepo,
            db,
            baseUrl: options?.baseUrl,
          });
        })
      );

      // Move past midnight before next loop iteration
      await sleepAbortable(2000, stopController.signal);
    }
  };

  if (!options?.disableBackgroundLoop) {
    void loop();
  }

  return {
    stop() {
      stopped = true;
      stopController.abort("scheduler stopped");
    },
    getNextTargetMs() {
      nextTargetMs = getNextTargetMidnightMs();
      return nextTargetMs;
    },
    getArmedCount() {
      return repos.accountRepo.getEnabled().length;
    },
    async triggerDryRun(accountId: string): Promise<ExecutionRun> {
      const acc = repos.accountRepo.getById(accountId);
      if (!acc) throw new Error("Account not found");
      const ntpState = getTimeState();
      const latencyState = await probeLatency({
        url: probeUrl,
        proxy: acc.proxyUrl,
      });
      const offsetsSec = resolveBurstOffsets(acc.timingMode, latencyState.oneWayMs, acc.customTimings);
      const anchorStartMs = getCalibratedNow() + 500;
      const baseMinuteMs = anchorStartMs - offsetsSec[0] * 1000;
      return executeAccountRun({
        account: acc,
        triggerType: "DRY_RUN",
        targetMidnightMs: anchorStartMs + Math.round((60 - offsetsSec[0]) * 1000),
        offsetsSec,
        baseMinuteMs,
        ntpState,
        latencyState,
        preCheckStatus: acc.accountStatus,
        accountRepo: repos.accountRepo,
        runRepo: repos.runRepo,
        logRepo: repos.logRepo,
        db,
        baseUrl: options?.baseUrl,
        dryRun: true,
      });
    },
    async triggerApplyNow(
      accountId: string,
      mode: "single" | "burst" = "single"
    ): Promise<ExecutionRun> {
      const acc = repos.accountRepo.getById(accountId);
      if (!acc) throw new Error("Account not found");
      if (mode === "single") {
        return runSingleManualApply(acc, repos.accountRepo, repos.runRepo, repos.logRepo, {
          db,
          baseUrl: options?.baseUrl,
        });
      }
      const ntpState = getTimeState();
      const latencyState = await probeLatency({
        url: probeUrl,
        proxy: acc.proxyUrl,
      });
      const offsetsSec = resolveBurstOffsets(acc.timingMode, latencyState.oneWayMs, acc.customTimings);
      const anchorStartMs = getCalibratedNow() + 100;
      const baseMinuteMs = anchorStartMs - offsetsSec[0] * 1000;
      return executeAccountRun({
        account: acc,
        triggerType: "MANUAL_APPLY",
        targetMidnightMs: anchorStartMs + Math.round((60 - offsetsSec[0]) * 1000),
        offsetsSec,
        baseMinuteMs,
        ntpState,
        latencyState,
        preCheckStatus: acc.accountStatus,
        accountRepo: repos.accountRepo,
        runRepo: repos.runRepo,
        logRepo: repos.logRepo,
        db,
        baseUrl: options?.baseUrl,
      });
    },
  };
}
