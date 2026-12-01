import dgram from "node:dgram";

export interface TimeState {
  offsetMs: number;
  source: string;
  lastSyncAt: number;
  sampleRttMs: number;
}

const NTP_EPOCH_OFFSET_SEC = 2208988800;
const DEFAULT_SNTP_HOSTS = ["time.google.com", "time.cloudflare.com", "pool.ntp.org"];
const DEFAULT_HTTP_TRACE_URL = "https://cloudflare.com/cdn-cgi/trace";

let currentTimeState: TimeState = {
  offsetMs: 0,
  source: "local",
  lastSyncAt: 0,
  sampleRttMs: 0,
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function readNtpTimestampMs(buf: Uint8Array, offset: number): number {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const sec = view.getUint32(offset, false);
  const frac = view.getUint32(offset + 4, false);
  return (sec - NTP_EPOCH_OFFSET_SEC) * 1000 + (frac / 0x100000000) * 1000;
}

export function buildSntpRequest(transmitMs: number): Uint8Array {
  const packet = new Uint8Array(48);
  packet[0] = 0x1b; // LI=0, VN=3, Mode=3 (client)
  const view = new DataView(packet.buffer);
  const sec = Math.floor(transmitMs / 1000) + NTP_EPOCH_OFFSET_SEC;
  const frac = Math.round(((transmitMs % 1000) / 1000) * 0x100000000);
  view.setUint32(40, sec >>> 0, false);
  view.setUint32(44, frac >>> 0, false);
  return packet;
}

export function parseSntpResponse(
  packet: Uint8Array,
  receiveMs: number,
  originateMs: number
): { offsetMs: number; rttMs: number } | null {
  if (packet.length < 48) return null;
  const stratum = packet[1];
  if (stratum === 0 || stratum >= 16) return null;

  const t1 = readNtpTimestampMs(packet, 32);
  const t2 = readNtpTimestampMs(packet, 40);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return null;

  const rttMs = Math.max(0, Math.round(receiveMs - originateMs - (t2 - t1)));
  const offsetMs = Math.round((t1 - originateMs + (t2 - receiveMs)) / 2);
  return { offsetMs, rttMs };
}

async function querySntpHost(
  host: string,
  port: number,
  timeoutMs: number
): Promise<{ host: string; offsetMs: number; rttMs: number } | null> {
  const socket = dgram.createSocket("udp4");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: { host: string; offsetMs: number; rttMs: number } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore close errors
      }
      resolve(res);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);

    const t0 = Date.now();
    const packet = buildSntpRequest(t0);

    socket.on("error", () => finish(null));
    socket.on("message", (msg) => {
      const t3 = Date.now();
      const parsed = parseSntpResponse(new Uint8Array(msg), t3, t0);
      finish(parsed ? { host, ...parsed } : null);
    });

    try {
      socket.send(packet, port, host, (err) => {
        if (err) finish(null);
      });
    } catch {
      finish(null);
    }
  });
}

async function syncFromHttpTrace(
  traceUrl: string,
  timeoutMs: number
): Promise<TimeState | null> {
  const samples: Array<{ offsetMs: number; rttMs: number }> = [];

  for (let i = 0; i < 5; i += 1) {
    try {
      const t0 = performance.now();
      const wall0 = Date.now();
      const res = await fetch(traceUrl, { signal: AbortSignal.timeout(timeoutMs) });
      const wall3 = Date.now();
      const rttMs = Math.max(0, Math.round(performance.now() - t0));
      if (!res.ok) continue;
      const body = await res.text();
      const match = body.match(/ts=(\d+(?:\.\d+)?)/);
      if (!match) continue;
      const serverTimeMs = parseFloat(match[1]) * 1000;
      const offsetMs = Math.round(serverTimeMs + rttMs / 2 - wall3);
      if (Number.isFinite(offsetMs) && wall3 >= wall0) {
        samples.push({ offsetMs, rttMs });
      }
    } catch {
      // skip failed sample
    }
  }

  if (samples.length === 0) return null;

  const trimmed =
    samples.length >= 4
      ? [...samples].sort((a, b) => a.offsetMs - b.offsetMs).slice(1, -1)
      : samples;

  return {
    offsetMs: median(trimmed.map((s) => s.offsetMs)),
    source: "http:cloudflare-trace",
    lastSyncAt: Date.now(),
    sampleRttMs: median(trimmed.map((s) => s.rttMs)),
  };
}

async function syncFromDateHeader(timeoutMs: number): Promise<TimeState | null> {
  try {
    const t0 = performance.now();
    const res = await fetch("https://time.google.com", {
      method: "HEAD",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const wall3 = Date.now();
    const rttMs = Math.max(0, Math.round(performance.now() - t0));
    const dateHdr = res.headers.get("date");
    if (!dateHdr) return null;
    const serverMs = Date.parse(dateHdr);
    if (!Number.isFinite(serverMs)) return null;
    return {
      offsetMs: Math.round(serverMs + rttMs / 2 - wall3),
      source: "http:time.google.com",
      lastSyncAt: Date.now(),
      sampleRttMs: rttMs,
    };
  } catch {
    return null;
  }
}

export async function syncTime(options?: {
  sntpHosts?: string[];
  sntpPort?: number;
  httpTraceUrl?: string;
  timeoutMs?: number;
}): Promise<TimeState> {
  const hosts = options?.sntpHosts?.length ? options.sntpHosts : DEFAULT_SNTP_HOSTS;
  const port = options?.sntpPort ?? 123;
  const timeoutMs = options?.timeoutMs ?? 1200;

  const sntpResults: Array<{ host: string; offsetMs: number; rttMs: number }> = [];
  for (let i = 0; i < 3; i += 1) {
    const host = hosts[i % hosts.length];
    const reply = await querySntpHost(host, port, timeoutMs);
    if (reply) sntpResults.push(reply);
  }

  if (sntpResults.length > 0) {
    const byRtt = [...sntpResults].sort((a, b) => a.rttMs - b.rttMs);
    const bestSlice = byRtt.slice(0, Math.min(3, byRtt.length));
    currentTimeState = {
      offsetMs: median(bestSlice.map((r) => r.offsetMs)),
      source: `sntp:${bestSlice[0].host}`,
      lastSyncAt: Date.now(),
      sampleRttMs: bestSlice[0].rttMs,
    };
    return currentTimeState;
  }

  const httpState = await syncFromHttpTrace(
    options?.httpTraceUrl ?? DEFAULT_HTTP_TRACE_URL,
    timeoutMs
  );
  if (httpState) {
    currentTimeState = httpState;
    return currentTimeState;
  }

  if (!options?.httpTraceUrl) {
    const dateState = await syncFromDateHeader(timeoutMs);
    if (dateState) {
      currentTimeState = dateState;
      return currentTimeState;
    }
  }

  currentTimeState = {
    offsetMs: currentTimeState.offsetMs,
    source: "local-fallback",
    lastSyncAt: Date.now(),
    sampleRttMs: 0,
  };
  return currentTimeState;
}

export function getCalibratedNow(): number {
  return Date.now() + currentTimeState.offsetMs;
}

export function getTimeState(): TimeState {
  return { ...currentTimeState };
}
