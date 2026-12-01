import { Database } from "bun:sqlite";
import type {
  Account,
  AccountStatus,
  CreateAccountInput,
  ExecutionLog,
  ExecutionRun,
  NewExecutionLog,
  RunTriggerType,
  RunVerdict,
  ShotTelemetry,
  TimingMode,
  UpdateAccountPatch,
} from "../domain/types";

interface AccountRow {
  id: string;
  label: string;
  c_user_id: string | null;
  service_token: string;
  proxy_url: string | null;
  session_valid: number;
  account_status: string;
  deadline_format: string | null;
  last_apply_result: number | null;
  auto_apply_enabled: number;
  timing_mode: string;
  custom_timings: string | null;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  account_id: string | null;
  trigger_type: string;
  target_midnight_ms: number;
  ntp_offset_ms: number | null;
  ntp_source: string | null;
  rtt_median_ms: number | null;
  one_way_ms: number | null;
  timing_mode: string | null;
  pre_check_status: string | null;
  final_verdict: string;
  diagnosis_hint: string | null;
  shots_json: string;
  started_at: number;
  finished_at: number;
}

interface LogRow {
  id: number;
  run_id: string | null;
  account_id: string | null;
  timestamp: number;
  action: string;
  result_code: number | null;
  message: string | null;
  raw_payload: string | null;
  error_details: string | null;
}

function parseCustomTimings(raw: string | null): number[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === "number") : null;
  } catch {
    return null;
  }
}

function mapAccount(row: AccountRow): Account {
  return {
    id: row.id,
    label: row.label,
    cUserId: row.c_user_id,
    serviceToken: row.service_token,
    proxyUrl: row.proxy_url,
    sessionValid: row.session_valid,
    accountStatus: row.account_status as AccountStatus,
    deadlineFormat: row.deadline_format,
    lastApplyResult: row.last_apply_result,
    autoApplyEnabled: row.auto_apply_enabled,
    timingMode: row.timing_mode as TimingMode,
    customTimings: parseCustomTimings(row.custom_timings),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRun(row: RunRow): ExecutionRun {
  let shots: ShotTelemetry[] = [];
  try {
    const parsed = JSON.parse(row.shots_json);
    if (Array.isArray(parsed)) shots = parsed;
  } catch {
    shots = [];
  }
  return {
    id: row.id,
    accountId: row.account_id,
    triggerType: row.trigger_type as RunTriggerType,
    targetMidnightMs: row.target_midnight_ms,
    ntpOffsetMs: row.ntp_offset_ms,
    ntpSource: row.ntp_source,
    rttMedianMs: row.rtt_median_ms,
    oneWayMs: row.one_way_ms,
    timingMode: row.timing_mode,
    preCheckStatus: row.pre_check_status,
    finalVerdict: row.final_verdict as RunVerdict,
    diagnosisHint: row.diagnosis_hint,
    shots,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function mapLog(row: LogRow): ExecutionLog {
  return {
    id: row.id,
    runId: row.run_id,
    accountId: row.account_id,
    timestamp: row.timestamp,
    action: row.action,
    resultCode: row.result_code,
    message: row.message,
    rawPayload: row.raw_payload,
    errorDetails: row.error_details,
  };
}

export function createAccountRepo(db: Database) {
  const selectAll = db.prepare<AccountRow, []>("SELECT * FROM accounts ORDER BY created_at DESC");
  const selectEnabled = db.prepare<AccountRow, []>(
    "SELECT * FROM accounts WHERE auto_apply_enabled = 1 AND session_valid = 1 ORDER BY created_at ASC"
  );
  const selectById = db.prepare<AccountRow, [string]>("SELECT * FROM accounts WHERE id = ?");
  const insertStmt = db.prepare(
    `INSERT INTO accounts (
      id, label, c_user_id, service_token, proxy_url,
      session_valid, account_status, deadline_format, last_apply_result,
      auto_apply_enabled, timing_mode, custom_timings, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, 'UNKNOWN', NULL, NULL, ?, ?, ?, ?, ?)`
  );
  const deleteStmt = db.prepare("DELETE FROM accounts WHERE id = ?");

  return {
    getAll(): Account[] {
      return selectAll.all().map(mapAccount);
    },
    getEnabled(): Account[] {
      return selectEnabled.all().map(mapAccount);
    },
    getById(id: string): Account | null {
      const row = selectById.get(id);
      return row ? mapAccount(row) : null;
    },
    create(input: CreateAccountInput): Account {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const autoApply = input.autoApplyEnabled ?? 1;
      const timingMode = input.timingMode ?? "adaptive";
      const customTimings = input.customTimings ? JSON.stringify(input.customTimings) : null;

      insertStmt.run(
        id,
        input.label,
        input.cUserId ?? null,
        input.serviceToken,
        input.proxyUrl ?? null,
        autoApply,
        timingMode,
        customTimings,
        now,
        now
      );

      return this.getById(id)!;
    },
    update(id: string, patch: UpdateAccountPatch): Account | null {
      const existing = this.getById(id);
      if (!existing) return null;

      const next = {
        label: patch.label ?? existing.label,
        cUserId: patch.cUserId !== undefined ? patch.cUserId : existing.cUserId,
        serviceToken: patch.serviceToken ?? existing.serviceToken,
        proxyUrl: patch.proxyUrl !== undefined ? patch.proxyUrl : existing.proxyUrl,
        sessionValid: patch.sessionValid ?? existing.sessionValid,
        accountStatus: patch.accountStatus ?? existing.accountStatus,
        deadlineFormat: patch.deadlineFormat !== undefined ? patch.deadlineFormat : existing.deadlineFormat,
        lastApplyResult: patch.lastApplyResult !== undefined ? patch.lastApplyResult : existing.lastApplyResult,
        autoApplyEnabled: patch.autoApplyEnabled ?? existing.autoApplyEnabled,
        timingMode: patch.timingMode ?? existing.timingMode,
        customTimings: patch.customTimings !== undefined ? patch.customTimings : existing.customTimings,
      };
      const now = new Date().toISOString();

      db.prepare(
        `UPDATE accounts SET
          label = ?, c_user_id = ?, service_token = ?, proxy_url = ?,
          session_valid = ?, account_status = ?, deadline_format = ?, last_apply_result = ?,
          auto_apply_enabled = ?, timing_mode = ?, custom_timings = ?, updated_at = ?
        WHERE id = ?`
      ).run(
        next.label,
        next.cUserId,
        next.serviceToken,
        next.proxyUrl,
        next.sessionValid,
        next.accountStatus,
        next.deadlineFormat,
        next.lastApplyResult,
        next.autoApplyEnabled,
        next.timingMode,
        next.customTimings ? JSON.stringify(next.customTimings) : null,
        now,
        id
      );

      return this.getById(id);
    },
    delete(id: string): boolean {
      const res = deleteStmt.run(id);
      return res.changes > 0;
    },
  };
}

export function createRunRepo(db: Database) {
  const insertStmt = db.prepare(
    `INSERT INTO execution_runs (
      id, account_id, trigger_type, target_midnight_ms,
      ntp_offset_ms, ntp_source, rtt_median_ms, one_way_ms,
      timing_mode, pre_check_status, final_verdict, diagnosis_hint,
      shots_json, started_at, finished_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const selectRecent = db.prepare<RunRow, [number]>(
    "SELECT * FROM execution_runs ORDER BY finished_at DESC LIMIT ?"
  );
  const selectById = db.prepare<RunRow, [string]>("SELECT * FROM execution_runs WHERE id = ?");
  const deleteAllStmt = db.prepare("DELETE FROM execution_runs");

  return {
    insert(run: ExecutionRun): ExecutionRun {
      insertStmt.run(
        run.id,
        run.accountId,
        run.triggerType,
        run.targetMidnightMs,
        run.ntpOffsetMs,
        run.ntpSource,
        run.rttMedianMs,
        run.oneWayMs,
        run.timingMode,
        run.preCheckStatus,
        run.finalVerdict,
        run.diagnosisHint,
        JSON.stringify(run.shots),
        run.startedAt,
        run.finishedAt
      );
      return run;
    },
    getRecent(limit = 50): ExecutionRun[] {
      return selectRecent.all(limit).map(mapRun);
    },
    getById(id: string): ExecutionRun | null {
      const row = selectById.get(id);
      return row ? mapRun(row) : null;
    },
    clearAll(): void {
      deleteAllStmt.run();
    },
  };
}

export function createLogRepo(db: Database) {
  const insertStmt = db.prepare(
    `INSERT INTO execution_logs (
      run_id, account_id, timestamp, action, result_code, message, raw_payload, error_details
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const selectRecent = db.prepare<LogRow, [number]>(
    "SELECT * FROM execution_logs ORDER BY id DESC LIMIT ?"
  );
  const deleteAllStmt = db.prepare("DELETE FROM execution_logs");

  const insertManyTx = db.transaction((entries: NewExecutionLog[]) => {
    const inserted: ExecutionLog[] = [];
    for (const entry of entries) {
      const info = insertStmt.run(
        entry.runId ?? null,
        entry.accountId ?? null,
        entry.timestamp,
        entry.action,
        entry.resultCode ?? null,
        entry.message ?? null,
        entry.rawPayload ?? null,
        entry.errorDetails ?? null
      );
      inserted.push({
        id: Number(info.lastInsertRowid),
        runId: entry.runId ?? null,
        accountId: entry.accountId ?? null,
        timestamp: entry.timestamp,
        action: entry.action,
        resultCode: entry.resultCode ?? null,
        message: entry.message ?? null,
        rawPayload: entry.rawPayload ?? null,
        errorDetails: entry.errorDetails ?? null,
      });
    }
    return inserted;
  });

  return {
    insert(entry: NewExecutionLog): ExecutionLog {
      return insertManyTx([entry])[0];
    },
    insertBatch(entries: NewExecutionLog[]): ExecutionLog[] {
      if (entries.length === 0) return [];
      return insertManyTx(entries);
    },
    getRecent(limit = 100): ExecutionLog[] {
      return selectRecent.all(limit).map(mapLog);
    },
    clearAll(): void {
      deleteAllStmt.run();
    },
  };
}
