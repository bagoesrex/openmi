import { Database } from "bun:sqlite";

export function initDatabase(dbPath: string): Database {
  const db = new Database(dbPath, { create: true });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      c_user_id TEXT,
      service_token TEXT NOT NULL,
      proxy_url TEXT,
      session_valid INTEGER DEFAULT 1,
      account_status TEXT DEFAULT 'UNKNOWN',
      deadline_format TEXT,
      last_apply_result INTEGER,
      auto_apply_enabled INTEGER DEFAULT 1,
      timing_mode TEXT DEFAULT 'adaptive',
      custom_timings TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS execution_runs (
      id TEXT PRIMARY KEY,
      account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
      trigger_type TEXT NOT NULL,
      target_midnight_ms INTEGER NOT NULL,
      ntp_offset_ms INTEGER,
      ntp_source TEXT,
      rtt_median_ms INTEGER,
      one_way_ms INTEGER,
      timing_mode TEXT,
      pre_check_status TEXT,
      final_verdict TEXT NOT NULL,
      diagnosis_hint TEXT,
      shots_json TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      finished_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS execution_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT,
      account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
      timestamp INTEGER NOT NULL,
      action TEXT NOT NULL,
      result_code INTEGER,
      message TEXT,
      raw_payload TEXT,
      error_details TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_runs_finished_at ON execution_runs(finished_at DESC);
    CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON execution_logs(timestamp DESC);
  `);
  return db;
}
