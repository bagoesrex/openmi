import { describe, expect, it } from "bun:test";
import { parseApiResponse } from "../src/services/xiaomi/parser";
import {
  evaluateAccountStatus,
  evaluateBurstShot,
} from "../src/services/xiaomi/state-machine";
import {
  ADAPTIVE_SPREAD_OFFSETS,
  LEGACY_ASIA_TIMINGS,
  generateDeviceId,
  resolveBurstOffsets,
} from "../src/services/xiaomi/burst";
import {
  applyBlAuth,
  checkSwitchValue,
  checkUserState,
  formatXiaomiHeaders,
  normalizeServiceToken,
  validateProxyUrl,
} from "../src/services/xiaomi/client";

describe("Xiaomi Global Protocol, Parser, State Machine & Burst", () => {
  it("parseApiResponse handles BOM, empty body, double-encoded JSON, plain numeric, and regex fallback", () => {
    const empty = parseApiResponse("   ");
    expect(empty.isStatusUnavailable).toBe(true);
    expect(empty.code).toBeNull();

    const bom = parseApiResponse(
      '\uFEFF{"code":0,"msg":"success","data":{"is_pass":4,"button_state":1,"deadline_format":""}}'
    );
    expect(bom.code).toBe(0);
    expect(bom.isPass).toBe(4);
    expect(bom.buttonState).toBe(1);
    expect(bom.isStatusUnavailable).toBe(false);

    const doubleEncoded = parseApiResponse(
      '"{\\"code\\":0,\\"data\\":{\\"apply_result\\":1,\\"deadline_format\\":\\"2026-12-10 00:00\\"}}"'
    );
    expect(doubleEncoded.code).toBe(0);
    expect(doubleEncoded.applyResult).toBe(1);
    expect(doubleEncoded.deadlineFormat).toBe("2026-12-10 00:00");

    const plainNum = parseApiResponse("100004");
    expect(plainNum.code).toBe(100004);

    const dirtyRegex = parseApiResponse(
      'broken prefix "code": 100003, "apply_result": 3, "msg": "ok" trailing'
    );
    expect(dirtyRegex.code).toBe(100003);
    expect(dirtyRegex.applyResult).toBe(3);
  });

  it("evaluateAccountStatus maps all Xiaomi state combinations", () => {
    expect(evaluateAccountStatus(parseApiResponse('{"code":100004}')).status).toBe("EXPIRED");
    expect(evaluateAccountStatus(parseApiResponse('{"code":10004}')).status).toBe("EXPIRED");
    expect(
      evaluateAccountStatus(
        parseApiResponse('{"code":0,"data":{"is_pass":1,"deadline_format":"2026-12-30"}}')
      )
    ).toEqual({
      status: "APPROVED",
      deadlineFormat: "2026-12-30",
      sessionValid: true,
      message: "Account already approved for unlock",
    });
    expect(
      evaluateAccountStatus(
        parseApiResponse('{"code":0,"data":{"is_pass":4,"button_state":1}}')
      ).status
    ).toBe("READY");
    expect(
      evaluateAccountStatus(
        parseApiResponse('{"code":0,"data":{"is_pass":4,"button_state":2,"deadline_format":"12/15"}}')
      ).status
    ).toBe("BLOCKED");
    expect(
      evaluateAccountStatus(
        parseApiResponse('{"code":0,"data":{"is_pass":4,"button_state":3}}')
      ).status
    ).toBe("TOO_NEW");
    expect(evaluateAccountStatus(parseApiResponse("")).status).toBe("UNKNOWN");
  });

  it("evaluateBurstShot never aborts on apply_result=3 and verifies 100003 / ambiguous", () => {
    const quota = evaluateBurstShot(parseApiResponse('{"code":0,"data":{"apply_result":3}}'));
    expect(quota.action).toBe("QUOTA_EXHAUSTED");
    expect(quota.shouldAbortWave).toBe(false);

    const provisional = evaluateBurstShot(parseApiResponse('{"code":100003,"msg":"check"}'));
    expect(provisional.action).toBe("PROVISIONAL_100003");
    expect(provisional.needsStatusResolve).toBe(true);
    expect(provisional.shouldAbortWave).toBe(false);

    const success = evaluateBurstShot(parseApiResponse('{"code":0,"data":{"apply_result":1}}'));
    expect(success.action).toBe("SUCCESS");
    expect(success.shouldAbortWave).toBe(true);

    const blockedCode = evaluateBurstShot(parseApiResponse('{"code":100001}'));
    expect(blockedCode.action).toBe("BLOCKED");
    expect(blockedCode.shouldAbortWave).toBe(true);

    const blockedResult = evaluateBurstShot(parseApiResponse('{"code":0,"data":{"apply_result":2}}'));
    expect(blockedResult.action).toBe("BLOCKED");
    expect(blockedResult.shouldAbortWave).toBe(true);

    const expired = evaluateBurstShot(parseApiResponse('{"code":100004}'));
    expect(expired.action).toBe("EXPIRED");
    expect(expired.shouldAbortWave).toBe(true);

    const rateLimited = evaluateBurstShot(parseApiResponse('{"code":0,"data":{"apply_result":6}}'));
    expect(rateLimited.action).toBe("RATE_LIMITED");
    expect(rateLimited.shouldAbortWave).toBe(true);

    const transient = evaluateBurstShot(parseApiResponse('{"code":0,"data":{"apply_result":5}}'));
    expect(transient.action).toBe("TRANSIENT");
    expect(transient.shouldAbortWave).toBe(false);

    const empty = evaluateBurstShot(parseApiResponse(""));
    expect(empty.action).toBe("AMBIGUOUS");
    expect(empty.needsStatusResolve).toBe(true);
    expect(empty.shouldAbortWave).toBe(false);
  });

  it("normalizes serviceToken without double encoding and validates proxy URLs", () => {
    expect(normalizeServiceToken(" abc+def/ghi= ")).toBe("abc%2Bdef%2Fghi%3D");
    expect(normalizeServiceToken("abc%2Bdef%2Fghi%3D")).toBe("abc%2Bdef%2Fghi%3D");

    expect(validateProxyUrl(null)).toBeNull();
    expect(validateProxyUrl("  ")).toBeNull();
    expect(validateProxyUrl("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(validateProxyUrl("https://user:pass@proxy.example:8443")).toBe(
      "https://user:pass@proxy.example:8443"
    );
    expect(() => validateProxyUrl("socks5://127.0.0.1:1080")).toThrow();
    expect(() => validateProxyUrl("not-a-url")).toThrow();
  });

  it("resolves adaptive, legacy_asia, and custom burst offsets and generates SHA-1 deviceId", () => {
    expect(ADAPTIVE_SPREAD_OFFSETS.length).toBe(5);
    expect(resolveBurstOffsets("adaptive", 10)).toEqual([59.93, 59.975, 60.005, 60.045, 60.11]);
    expect(resolveBurstOffsets("legacy_asia", 10)).toEqual(LEGACY_ASIA_TIMINGS);
    expect(resolveBurstOffsets("custom", 10, [59.8, 59.2, 60.1])).toEqual([59.2, 59.8, 60.1]);

    const devId = generateDeviceId();
    expect(devId).toMatch(/^[0-9A-F]{40}$/);
    expect(devId).not.toBe(generateDeviceId());
  });

  it("sends okhttp/4.12.0 headers and handles checkSwitchValue, checkUserState, and applyBlAuth", async () => {
    let seenHeaders: Record<string, string> = {};
    let seenBody = "";
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        seenHeaders = Object.fromEntries(req.headers.entries());
        if (url.pathname.endsWith("/bl-switch/value")) {
          return new Response('{"code":0,"data":1}', { status: 200 });
        }
        if (url.pathname.endsWith("/user/bl-switch/state")) {
          return new Response('{"code":0,"data":{"is_pass":4,"button_state":1}}', { status: 200 });
        }
        if (url.pathname.endsWith("/apply/bl-auth")) {
          seenBody = await req.text();
          return new Response("", { status: 200 });
        }
        return new Response("not found", { status: 404 });
      },
    });

    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const headers = formatXiaomiHeaders("tok+1/2=", "A".repeat(40));
      expect(headers["User-Agent"]).toBe("okhttp/4.12.0");
      expect(headers["Cookie"]).toContain("new_bbs_serviceToken=tok%2B1%2F2%3D;");
      expect(headers["Cookie"]).toContain("versionCode=500411;versionName=5.4.11;");
      expect(headers["Cookie"]).toContain(`deviceId=${"A".repeat(40)};`);

      const sw = await checkSwitchValue({ baseUrl });
      expect(sw.httpStatus).toBe(200);

      const st = await checkUserState(
        { serviceToken: "tok+1/2=", proxyUrl: null },
        { baseUrl }
      );
      expect(st.parsed.isPass).toBe(4);
      expect(seenHeaders["user-agent"]).toBe("okhttp/4.12.0");

      const ap = await applyBlAuth(
        { serviceToken: "tok+1/2=", proxyUrl: null },
        { isRetry: true, deviceId: "B".repeat(40), baseUrl }
      );
      expect(seenBody).toBe('{"is_retry":true}');
      expect(ap.parsed.isStatusUnavailable).toBe(true);
    } finally {
      server.stop(true);
    }
  });
});
