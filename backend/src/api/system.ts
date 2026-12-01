import { Elysia } from "elysia";
import type { SchedulerController } from "../services/scheduler";
import { getLatencyState, probeLatency } from "../services/time/latency";
import { getCalibratedNow, getTimeState, syncTime } from "../services/time/ntp";

export function createSystemRoutes(options: {
  scheduler: SchedulerController;
  xiaomiBaseUrl?: string;
}) {
  const probeUrl = options.xiaomiBaseUrl
    ? `${options.xiaomiBaseUrl}/bl-switch/value`
    : undefined;

  return new Elysia({ prefix: "/api/system" })
    .get("/status", () => {
      const time = getTimeState();
      const latency = getLatencyState();
      return {
        calibratedNowMs: getCalibratedNow(),
        ntpOffsetMs: time.offsetMs,
        ntpSource: time.source,
        lastSyncAt: time.lastSyncAt,
        sampleRttMs: time.sampleRttMs,
        coldConnectMs: latency.coldConnectMs,
        warmRttMedianMs: latency.warmRttMedianMs,
        oneWayMs: latency.oneWayMs,
        latencyMeasuredAt: latency.measuredAt,
        latencySource: latency.source,
        nextTargetMs: options.scheduler.getNextTargetMs(),
        armedAccountsCount: options.scheduler.getArmedCount(),
      };
    })
    .post("/probe", async () => {
      const time = await syncTime();
      const latency = await probeLatency({ url: probeUrl });
      return {
        calibratedNowMs: getCalibratedNow(),
        ntpOffsetMs: time.offsetMs,
        ntpSource: time.source,
        lastSyncAt: time.lastSyncAt,
        sampleRttMs: time.sampleRttMs,
        coldConnectMs: latency.coldConnectMs,
        warmRttMedianMs: latency.warmRttMedianMs,
        oneWayMs: latency.oneWayMs,
        latencyMeasuredAt: latency.measuredAt,
        latencySource: latency.source,
        nextTargetMs: options.scheduler.getNextTargetMs(),
        armedAccountsCount: options.scheduler.getArmedCount(),
      };
    });
}
