export interface LatencyState {
  coldConnectMs: number;
  warmRttMedianMs: number;
  oneWayMs: number;
  measuredAt: number;
  source: string;
}

const DEFAULT_PROBE_URL = "https://sgp-api.buy.mi.com/bbs/api/global/bl-switch/value";

let currentLatencyState: LatencyState = {
  coldConnectMs: 0,
  warmRttMedianMs: 200,
  oneWayMs: 100,
  measuredAt: 0,
  source: "unmeasured",
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export async function probeLatency(options?: {
  url?: string;
  samples?: number;
  proxy?: string | null;
  timeoutMs?: number;
  persist?: boolean;
}): Promise<LatencyState> {
  const url = options?.url ?? DEFAULT_PROBE_URL;
  const totalSamples = Math.max(2, options?.samples ?? 4);
  const timeoutMs = options?.timeoutMs ?? 2500;
  const shouldPersist = options?.persist ?? !options?.proxy;
  const rtts: number[] = [];

  for (let i = 0; i < totalSamples; i += 1) {
    const start = performance.now();
    try {
      const fetchInit: RequestInit & { proxy?: string } = {
        method: "GET",
        headers: {
          "User-Agent": "okhttp/4.12.0",
          Connection: "keep-alive",
        },
        signal: AbortSignal.timeout(timeoutMs),
      };
      if (options?.proxy) {
        fetchInit.proxy = options.proxy;
      }
      const res = await fetch(url, fetchInit);
      await res.arrayBuffer();
      rtts.push(Math.max(1, Math.round(performance.now() - start)));
    } catch {
      // ignore failed sample
    }
  }

  if (rtts.length === 0) {
    const failed: LatencyState = {
      coldConnectMs: 0,
      warmRttMedianMs: 200,
      oneWayMs: 100,
      measuredAt: Date.now(),
      source: "probe-failed",
    };
    if (shouldPersist) {
      currentLatencyState = failed;
      return getLatencyState();
    }
    return failed;
  }

  const coldConnectMs = rtts[0];
  const warmSamples = rtts.length > 1 ? rtts.slice(1) : rtts;
  const warmRttMedianMs = median(warmSamples);
  const oneWayMs = Math.max(2, Math.round(warmRttMedianMs / 2));

  const measured: LatencyState = {
    coldConnectMs,
    warmRttMedianMs,
    oneWayMs,
    measuredAt: Date.now(),
    source: options?.proxy ? "proxy-probe" : "direct-probe",
  };
  if (shouldPersist) {
    currentLatencyState = measured;
    return getLatencyState();
  }
  return measured;
}

export function getLatencyState(): LatencyState {
  return { ...currentLatencyState };
}
