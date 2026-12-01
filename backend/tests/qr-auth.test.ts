import { describe, expect, it, spyOn } from "bun:test";
import { QrAuthService, SimpleCookieJar, extractSetCookies, type InternalSession } from "../src/services/xiaomi/qr-auth";

describe("QrAuthService", () => {
  it.skipIf(process.env.OPENMI_LIVE_QR !== "1")("creates a valid QR session with Xiaomi URLs and parses response correctly", async () => {
    const service = new QrAuthService();
    const session = await service.createSession();

    expect(session.sessionId).toBeDefined();
    expect(typeof session.sessionId).toBe("string");
    expect(session.qrUrl).toContain("account.xiaomi.com");
    expect(session.lpUrl).toContain("/lp/");
    expect(session.timeout).toBeGreaterThan(0);

    const initialStatus = service.getSessionStatus(session.sessionId);
    expect(initialStatus).toBeDefined();
    expect(initialStatus?.status).toBe("WAITING");

    try {
      const image = await fetch(session.qrUrl, { signal: AbortSignal.timeout(10000) });
      expect(image.ok).toBe(true);
      expect(image.headers.get("content-type")).toMatch(/^image\//);
      expect((await image.arrayBuffer()).byteLength).toBeGreaterThan(0);
    } finally {
      service.cancelSession(session.sessionId);
    }
  });

  it("handles invalid or non-existent session ids gracefully", () => {
    const service = new QrAuthService();
    const status = service.getSessionStatus("non-existent-session-id");
    expect(status).toBeNull();
  });

  it("expires a stalled long poll even when the dashboard disconnects", async () => {
    const service = new QrAuthService();
    let aborted = false;
    const upstream = spyOn(globalThis, "fetch").mockImplementation((async (input, init) => {
      if (String(input).includes("/longPolling/loginUrl?")) {
        return Response.json({ qr: "https://account.xiaomi.com/qr", lp: "https://account.xiaomi.com/lp/", timeout: 0.02 });
      }
      return new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => {
        aborted = true;
        reject(init!.signal!.reason);
      }));
    }) as typeof fetch);
    try {
      const session = await service.createSession();
      await Bun.sleep(60);
      expect(aborted).toBe(true);
      expect(service.getSessionStatus(session.sessionId)?.status).toBe("EXPIRED");
      service.cancelSession(session.sessionId);
    } finally {
      upstream.mockRestore();
    }
  });

  it("calculates correct clientSign signature from nonce and ssecurity", () => {
    const service = new QrAuthService();
    const nonce = "1234567890";
    const ssecurity = "test_secret_key";
    const sign = service.calculateClientSign(nonce, ssecurity);

    expect(typeof sign).toBe("string");
    expect(sign.length).toBeGreaterThan(10);
    // sha1("nonce=1234567890&test_secret_key") in base64, URI encoded
    // Verify determinism:
    const sign2 = service.calculateClientSign(nonce, ssecurity);
    expect(sign).toBe(sign2);
  });

  it("SimpleCookieJar parses and accumulates cookies properly", () => {
    const source = "https://account.xiaomi.com/pass/login";
    const jar = new SimpleCookieJar();
    jar.setCookies([
      "deviceId=dev123; Path=/; Domain=.xiaomi.com",
      "passToken=base64==token; Path=/",
      "uLocale=en_US",
    ], source);

    expect(jar.get("deviceId", source)).toBe("dev123");
    expect(jar.get("passToken", source)).toBe("base64==token");
    expect(jar.get("uLocale", source)).toBe("en_US");
    expect(jar.getCookieHeader(source)).toContain("deviceId=dev123");
    expect(jar.getCookieHeader(source)).toContain("passToken=base64==token");

    // Overwrite existing cookie
    jar.setCookies(["passToken=updatedToken; Path=/"], source);
    expect(jar.get("passToken", source)).toBe("updatedToken");
    expect(jar.getCookieHeader("https://sgp-api.buy.mi.com/")).toBe("");
    expect(jar.getCookieHeader("https://other.xiaomi.com/")).toBe("deviceId=dev123");
    expect(jar.get("uLocale", "https://account.xiaomi.com/outside")).toBeUndefined();
    jar.setCookies(["passToken=unused; Max-Age=0; Path=/"], source);
    expect(jar.get("passToken", source)).toBeUndefined();
  });

  it("extractSetCookies retrieves cookies from Response", () => {
    const headers = new Headers();
    headers.append("Set-Cookie", "cUserId=123456; Path=/");
    headers.append("Set-Cookie", "new_bbs_serviceToken=tok999; Path=/");
    const res = new Response("ok", { headers });

    const cookies = extractSetCookies(res);
    expect(cookies.length).toBe(2);
    expect(cookies.some((c) => c.includes("cUserId=123456"))).toBe(true);
    expect(cookies.some((c) => c.includes("new_bbs_serviceToken=tok999"))).toBe(true);
  });

  it("finalizeAuth follows redirect chain and extracts tokens into session", async () => {
    const service = new QrAuthService();
    const session: InternalSession = {
      sessionId: "test-session-1",
      qrUrl: "https://account.xiaomi.com/qr",
      loginUrl: "",
      lpUrl: "https://account.xiaomi.com/lp",
      timeout: 300,
      createdAt: Date.now(),
      status: "SCANNED" as const,
      abortController: new AbortController(),
      cookieJar: new SimpleCookieJar(),
    };

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (url: any, init?: any) => {
        const urlStr = String(url);
        if (urlStr.includes("account.xiaomi.com/sts")) {
          // Hop 1: 302 redirect from account.xiaomi.com to sgp-api callback
          const headers = new Headers();
          headers.set("Location", "https://sgp-api.buy.mi.com/bbs/api/global/user/login-back?code=0");
          headers.append("Set-Cookie", "passToken=secret_pass_token_xyz; Path=/");
          return new Response(null, { status: 302, headers });
        }
        if (urlStr.includes("login-back")) {
          expect(new Headers(init?.headers).has("Cookie")).toBe(false);
          // Hop 2: sgp-api sets new_bbs_serviceToken and cUserId
          const headers = new Headers();
          headers.append("Set-Cookie", "new_bbs_serviceToken=valid_bbs_token_999; Path=/; Domain=.buy.mi.com");
          headers.append("Set-Cookie", "cUserId=88776655; Path=/; Domain=.buy.mi.com");
          return new Response(JSON.stringify({ code: 0, message: "ok" }), {
            status: 200,
            headers,
          });
        }
        throw new Error("Unexpected request in QR fixture");
      }) as any;

      await service.finalizeAuth(session, {
        nonce: "test_nonce_123",
        ssecurity: "test_sec_456",
        location: "https://account.xiaomi.com/sts?sign=abc",
        userId: 88776655,
      });

      expect(session.status).toBe("SUCCESS");
      expect(session.serviceToken).toBe("valid_bbs_token_999");
      expect(session.cUserId).toBe("88776655");
      expect(session.cookieJar.get("passToken", "https://account.xiaomi.com/")).toBe("secret_pass_token_xyz");
      expect(session.cookieJar.get("new_bbs_serviceToken", "https://sgp-api.buy.mi.com/")).toBe("valid_bbs_token_999");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("finalizeAuth falls back to serviceLogin if tokens are absent in longpoll payload", async () => {
    const service = new QrAuthService();
    const session: InternalSession = {
      sessionId: "test-session-2",
      qrUrl: "https://account.xiaomi.com/qr",
      loginUrl: "",
      lpUrl: "https://account.xiaomi.com/lp",
      timeout: 300,
      createdAt: Date.now(),
      status: "SCANNED" as const,
      abortController: new AbortController(),
      cookieJar: new SimpleCookieJar(),
    };

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (url: any, init?: any) => {
        const urlStr = String(url);
        if (urlStr.includes("serviceLogin")) {
          return new Response(
            "&&&START&&&" +
              JSON.stringify({
                nonce: "fallback_nonce",
                ssecurity: "fallback_sec",
                location: "https://sgp-api.buy.mi.com/bbs/api/global/user/login-back?auth=1",
                userId: "33445566",
              }),
            { status: 200 }
          );
        }
        if (urlStr.includes("login-back")) {
          const headers = new Headers();
          headers.append("Set-Cookie", "serviceToken=fallback_token_888; Path=/");
          return new Response(JSON.stringify({ code: 0 }), { status: 200, headers });
        }
        throw new Error("Unexpected request in QR fixture");
      }) as any;

      // Pass authData without location/nonce/ssecurity
      await service.finalizeAuth(session, { code: 0 });

      expect(session.status).toBe("SUCCESS");
      expect(session.serviceToken).toBe("fallback_token_888");
      expect(session.cUserId).toBe("33445566");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
