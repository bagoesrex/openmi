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
    expect(accounts.getAll().length).toBe(1);
    expect(accounts.getEnabled().length).toBe(1);

    const updated = accounts.update(acc.id, {
      accountStatus: "READY",
      autoApplyEnabled: 0,
    });
    expect(updated?.accountStatus).toBe("READY");
    expect(accounts.getEnabled().length).toBe(0);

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
        seq: 1,
        deviceIdPrefix: "AABBCCDD",
        scheduledAtMs: 1000,
        firedAtMs: 1001,
        jitterMs: 1,
        completedAtMs: 1015,
        durationMs: 14,
        estServerArrivalMs: 1007,
        httpStatus: 200,
        apiCode: 0,
        applyResult: 3,
        outcome: "QUOTA_EXHAUSTED",
        rawBodySnippet: "{}",
      }],
      startedAt: 990,
      finishedAt: 1020,
    });

    const loaded = runs.getById("run-1");
    expect(loaded?.shots.length).toBe(1);
    expect(loaded?.shots[0].jitterMs).toBe(1);
    expect(runs.getRecent(10).length).toBe(1);

    logs.insertBatch([
      { runId: "run-1", accountId: acc.id, timestamp: 1000, action: "BURST_SHOT", resultCode: 3, message: "Shot 1" },
      { runId: "run-1", accountId: acc.id, timestamp: 1010, action: "BURST_DONE", resultCode: 3, message: "Done" },
    ]);
    expect(logs.getRecent(10).length).toBe(2);
    logs.clearAll();
    expect(logs.getRecent(10).length).toBe(0);

    expect(accounts.delete(acc.id)).toBe(true);
    expect(runs.getById("run-1")).toBeNull();
  });
});
