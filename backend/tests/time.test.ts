import { describe, expect, it } from "bun:test";
import {
  buildSntpRequest,
  parseSntpResponse,
  syncTime,
  getCalibratedNow,
} from "../src/services/time/ntp";
import { probeLatency, getLatencyState } from "../src/services/time/latency";

const NTP_EPOCH_OFFSET_SEC = 2208988800;

function writeNtpTimestamp(buf: Uint8Array, offset: number, unixMs: number) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const sec = Math.floor(unixMs / 1000) + NTP_EPOCH_OFFSET_SEC;
  const frac = Math.round(((unixMs % 1000) / 1000) * 0x100000000);
  view.setUint32(offset, sec >>> 0, false);
  view.setUint32(offset + 4, frac >>> 0, false);
}

describe("Precision Time Calibration & Latency Prober", () => {
  it("computes exact SNTP offset and RTT from RFC 4330 packet", () => {
    const t0 = 1796227000000;
    const req = buildSntpRequest(t0);
    expect(req.length).toBe(48);
    expect(req[0]).toBe(0x1b);

    // Server clock is +250ms ahead of local clock; network 10ms each way
    const t1 = t0 + 260;
    const t2 = t0 + 262;
    const t3 = t0 + 22;

    const resp = new Uint8Array(48);
    resp[0] = 0x1c;
    resp[1] = 2; // stratum 2
    // copy originate timestamp from request transmit bytes (40..47 -> 24..31)
    resp.set(req.subarray(40, 48), 24);
    writeNtpTimestamp(resp, 32, t1);
    writeNtpTimestamp(resp, 40, t2);

    const parsed = parseSntpResponse(resp, t3, t0);
    expect(parsed).not.toBeNull();
    // offset = ((260) + (240)) / 2 = +250ms; rtt = (22) - (2) = 20ms
    expect(Math.abs(parsed!.offsetMs - 250)).toBeLessThanOrEqual(1);
    expect(Math.abs(parsed!.rttMs - 20)).toBeLessThanOrEqual(1);
  });

  it("syncTime uses local UDP SNTP server and falls back to HTTP trace when SNTP fails", async () => {
    const serverOffsetMs = 180;
    const udp = await Bun.udpSocket({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data(socket, buf, port, addr) {
          const resp = new Uint8Array(48);
          resp[0] = 0x1c;
          resp[1] = 2;
          resp.set(buf.subarray(40, 48), 24);
          const serverNow = Date.now() + serverOffsetMs;
          writeNtpTimestamp(resp, 32, serverNow);
          writeNtpTimestamp(resp, 40, serverNow + 1);
          socket.send(resp, port, addr);
        },
      },
    });

    try {
      const state = await syncTime({
        sntpHosts: ["127.0.0.1"],
        sntpPort: udp.port,
        timeoutMs: 500,
      });
      expect(state.source.startsWith("sntp:")).toBe(true);
      expect(Math.abs(state.offsetMs - serverOffsetMs)).toBeLessThan(35);
      expect(Math.abs(getCalibratedNow() - (Date.now() + state.offsetMs))).toBeLessThan(20);
    } finally {
      udp.close();
    }

    // Now verify HTTP trace fallback when SNTP port is closed
    const httpServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        const tsSec = ((Date.now() + 420) / 1000).toFixed(3);
        return new Response(`fl=1f1\nts=${tsSec}\n`, { status: 200 });
      },
    });

    try {
      const fallbackState = await syncTime({
        sntpHosts: ["127.0.0.1"],
        sntpPort: 1,
        httpTraceUrl: `http://127.0.0.1:${httpServer.port}/cdn-cgi/trace`,
        timeoutMs: 150,
      });
      expect(fallbackState.source).toBe("http:cloudflare-trace");
      expect(Math.abs(fallbackState.offsetMs - 420)).toBeLessThan(60);
    } finally {
      httpServer.stop(true);
    }
  });

  it("probeLatency discards cold sample #1 and computes warm median and oneWayMs", async () => {
    let count = 0;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch() {
        count += 1;
        // Sample 1 simulated slow cold TLS/DNS (~60ms); warm samples ~16ms
        await Bun.sleep(count === 1 ? 60 : 16);
        return new Response(JSON.stringify({ code: 0, data: 1 }), { status: 200 });
      },
    });

    try {
      const latency = await probeLatency({
        url: `http://127.0.0.1:${server.port}/bl-switch/value`,
        samples: 4,
        timeoutMs: 1000,
      });
      expect(count).toBe(4);
      expect(latency.coldConnectMs).toBeGreaterThanOrEqual(45);
      expect(latency.warmRttMedianMs).toBeLessThan(45);
      expect(latency.oneWayMs).toBe(Math.max(2, Math.round(latency.warmRttMedianMs / 2)));
      expect(getLatencyState().warmRttMedianMs).toBe(latency.warmRttMedianMs);

      const nonPersisted = await probeLatency({
        url: "http://127.0.0.1:1/nonexistent-unreached",
        samples: 2,
        timeoutMs: 100,
        persist: false,
      });
      expect(nonPersisted.source).toBe("probe-failed");
      expect(getLatencyState().source).toBe("direct-probe");
      expect(getLatencyState().warmRttMedianMs).toBe(latency.warmRttMedianMs);
    } finally {
      server.stop(true);
    }
  });
});
