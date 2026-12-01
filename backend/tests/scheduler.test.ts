import { describe, expect, it } from "bun:test";
import { initDatabase } from "../src/db/schema";
import { createAccountRepo, createLogRepo, createRunRepo } from "../src/db/repository";
import {
  executeAccountRun,
  getNextTargetMidnightMs,
  runPreCheck,
} from "../src/services/scheduler";
import { formatRunReportMarkdown, redactSecretText } from "../src/services/runs";

describe("Precision Scheduler, Zero-I/O Burst Runner & Diagnostics", () => {
  it("computes next 00:00:00.000 GMT+8 (16:00:00.000 UTC)", () => {
    // 2026-12-02 15:00:00.000 UTC -> same day 16:00:00.000 UTC
    const before = Date.UTC(2026, 11, 2, 15, 0, 0, 0);
    expect(getNextTargetMidnightMs(before)).toBe(Date.UTC(2026, 11, 2, 16, 0, 0, 0));

    // 2026-12-02 16:00:00.000 UTC -> next day 16:00:00.000 UTC
    const exact = Date.UTC(2026, 11, 2, 16, 0, 0, 0);
    expect(getNextTargetMidnightMs(exact)).toBe(Date.UTC(2026, 11, 3, 16, 0, 0, 0));
  });

  it("does NOT abort wave on apply_result=3 and aborts remaining shots on shot #3 SUCCESS", async () => {
    const db = initDatabase(":memory:");
    const accountRepo = createAccountRepo(db);
    const runRepo = createRunRepo(db);
    const logRepo = createLogRepo(db);
    const acc = accountRepo.create({ label: "A1", serviceToken: "secret+token/123=" });

    let applyHits = 0;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname.endsWith("/apply/bl-auth")) {
          applyHits += 1;
          if (applyHits < 3) {
            return new Response('{"code":0,"data":{"apply_result":3}}', { status: 200 });
          }
          return new Response('{"code":0,"data":{"apply_result":1}}', { status: 200 });
        }
        if (url.pathname.endsWith("/user/bl-switch/state")) {
          return new Response(
            '{"code":0,"data":{"is_pass":1,"deadline_format":"2026-12-10 00:00"}}',
            { status: 200 }
          );
        }
        return new Response("not found", { status: 404 });
      },
    });

    try {
      const now = Date.now();
      const baseMinuteMs = now + 40;
      const run = await executeAccountRun({
        account: acc,
        triggerType: "SCHEDULED",
        targetMidnightMs: baseMinuteMs + 60_000,
        baseMinuteMs,
        offsetsSec: [0.0, 0.05, 0.1, 0.25, 0.4],
        ntpState: { offsetMs: 0, source: "test", lastSyncAt: now, sampleRttMs: 2 },
        latencyState: {
          coldConnectMs: 5,
          warmRttMedianMs: 4,
          oneWayMs: 2,
          measuredAt: now,
          source: "test",
        },
        accountRepo,
        runRepo,
        logRepo,
        db,
        baseUrl: `http://127.0.0.1:${server.port}`,
      });

      expect(applyHits).toBe(3);
      expect(run.finalVerdict).toBe("SUCCESS");
      expect(accountRepo.getById(acc.id)?.accountStatus).toBe("APPROVED");
      expect(accountRepo.getById(acc.id)?.deadlineFormat).toBe("2026-12-10 00:00");
      expect(runRepo.getById(run.id)?.shots.length).toBe(3);
    } finally {
      server.stop(true);
    }
  });

  it("confirms provisional code=100003 via resolveStatus() and handles empty HTTP 200 safely", async () => {
    const db = initDatabase(":memory:");
    const accountRepo = createAccountRepo(db);
    const runRepo = createRunRepo(db);
    const logRepo = createLogRepo(db);
    const acc1 = accountRepo.create({ label: "Prov", serviceToken: "tok1" });
    const acc2 = accountRepo.create({ label: "Empty", serviceToken: "tok2" });

    let mode: "100003" | "empty" = "100003";
    let authCalls = 0;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname.endsWith("/apply/bl-auth")) {
          authCalls += 1;
          if (mode === "100003") {
            return new Response('{"code":100003,"msg":"verifying"}', { status: 200 });
          }
          return new Response("", { status: 200 });
        }
        if (url.pathname.endsWith("/user/bl-switch/state")) {
          if (mode === "100003") {
            return new Response('{"code":0,"data":{"is_pass":1,"deadline_format":"2026-12-20"}}', {
              status: 200,
            });
          }
          return new Response('{"code":0,"data":{"is_pass":4,"button_state":1}}', { status: 200 });
        }
        return new Response("404", { status: 404 });
      },
    });

    try {
      const now = Date.now();
      const baseMinuteMs = now + 20;
      const run1 = await executeAccountRun({
        account: acc1,
        triggerType: "SCHEDULED",
        targetMidnightMs: baseMinuteMs + 60_000,
        baseMinuteMs,
        offsetsSec: [0.0, 0.15, 0.3],
        ntpState: { offsetMs: 0, source: "test", lastSyncAt: now, sampleRttMs: 2 },
        latencyState: {
          coldConnectMs: 4,
          warmRttMedianMs: 4,
          oneWayMs: 2,
          measuredAt: now,
          source: "test",
        },
        accountRepo,
        runRepo,
        logRepo,
        db,
        baseUrl: `http://127.0.0.1:${server.port}`,
      });
      expect(authCalls).toBe(1);
      expect(run1.finalVerdict).toBe("SUCCESS");

      mode = "empty";
      const run2 = await executeAccountRun({
        account: acc2,
        triggerType: "SCHEDULED",
        targetMidnightMs: Date.now() + 60_000,
        baseMinuteMs: Date.now() + 10,
        offsetsSec: [0.0],
        ntpState: { offsetMs: 0, source: "test", lastSyncAt: now, sampleRttMs: 2 },
        latencyState: {
          coldConnectMs: 4,
          warmRttMedianMs: 4,
          oneWayMs: 2,
          measuredAt: now,
          source: "test",
        },
        accountRepo,
        runRepo,
        logRepo,
        db,
        baseUrl: `http://127.0.0.1:${server.port}`,
      });
      expect(run2.finalVerdict).toBe("AMBIGUOUS");
    } finally {
      server.stop(true);
    }
  });

  it("pre-check keeps accounts armed on 502 glitches and excludes EXPIRED & TOO_NEW", async () => {
    const db = initDatabase(":memory:");
    const accountRepo = createAccountRepo(db);
    const runRepo = createRunRepo(db);
    const logRepo = createLogRepo(db);

    const accGlitch = accountRepo.create({ label: "Glitch", serviceToken: "tok_glitch" });
    const accExpired = accountRepo.create({ label: "Expired", serviceToken: "tok_expired" });
    const accTooNew = accountRepo.create({ label: "TooNew", serviceToken: "tok_toonew" });

    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const cookie = req.headers.get("cookie") || "";
        if (cookie.includes("tok_glitch")) {
          return new Response("Bad Gateway", { status: 502 });
        }
        if (cookie.includes("tok_expired")) {
          return new Response('{"code":100004,"msg":"need login"}', { status: 200 });
        }
        if (cookie.includes("tok_toonew")) {
          return new Response('{"code":0,"data":{"is_pass":4,"button_state":3}}', { status: 200 });
        }
        return new Response('{"code":0,"data":{"is_pass":4,"button_state":1}}', { status: 200 });
      },
    });

    try {
      const armed = await runPreCheck(
        [accGlitch, accExpired, accTooNew],
        accountRepo,
        runRepo,
        logRepo,
        {
          targetMidnightMs: Date.now() + 30_000,
          ntpState: { offsetMs: 0, source: "test", lastSyncAt: Date.now(), sampleRttMs: 2 },
          latencyState: {
            coldConnectMs: 4,
            warmRttMedianMs: 4,
            oneWayMs: 2,
            measuredAt: Date.now(),
            source: "test",
          },
          baseUrl: `http://127.0.0.1:${server.port}`,
        }
      );

      expect(armed.map((a) => a.id)).toEqual([accGlitch.id]);
      expect(accountRepo.getById(accGlitch.id)?.sessionValid).toBe(1);
      expect(accountRepo.getById(accExpired.id)?.sessionValid).toBe(0);
      expect(accountRepo.getById(accExpired.id)?.accountStatus).toBe("EXPIRED");
      expect(accountRepo.getById(accTooNew.id)?.accountStatus).toBe("TOO_NEW");
    } finally {
      server.stop(true);
    }
  });

  it("redacts serviceToken in run markdown reports", () => {
    const token = "superSecretToken+123456/XYZ=";
    const text = `Cookie: new_bbs_serviceToken=${encodeURIComponent(token)}; raw=${token}`;
    const redacted = redactSecretText(text, [token]);
    expect(redacted).not.toContain(token);
    expect(redacted).not.toContain(encodeURIComponent(token));

    const md = formatRunReportMarkdown(
      {
        id: "run-r1",
        accountId: "acc-1",
        triggerType: "DRY_RUN",
        targetMidnightMs: 1796227200000,
        ntpOffsetMs: -5,
        ntpSource: "sntp:time.google.com",
        rttMedianMs: 12,
        oneWayMs: 6,
        timingMode: "adaptive",
        preCheckStatus: "READY",
        finalVerdict: "QUOTA_EXHAUSTED",
        diagnosisHint: "All shots arrived early",
        shots: [
          {
            seq: 1,
            deviceIdPrefix: "AABBCCDD",
            scheduledAtMs: 1796227199990,
            firedAtMs: 1796227199991,
            jitterMs: 1,
            completedAtMs: 1796227200003,
            durationMs: 12,
            estServerArrivalMs: 1796227199997,
            httpStatus: 200,
            apiCode: 0,
            applyResult: 3,
            outcome: "QUOTA_EXHAUSTED",
            rawBodySnippet: `err ${token}`,
          },
        ],
        startedAt: 1796227199980,
        finishedAt: 1796227200010,
      },
      "MainAccount",
      [token]
    );
    expect(md).toContain("MainAccount");
    expect(md).not.toContain(token);
  });
});
