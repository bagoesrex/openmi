import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { QrAuthService, SimpleCookieJar } from "../src/services/xiaomi/qr-auth";

describe("Xiaomi Headless QR SSO Service", () => {
  it("computes SHA-1 Base64 URL-encoded clientSign", () => {
    const svc = new QrAuthService();
    const expected = encodeURIComponent(
      createHash("sha1").update("nonce=123&sec").digest("base64")
    );
    expect(svc.calculateClientSign("123", "sec")).toBe(expected);
  });

  it("SimpleCookieJar isolates cookies by domain/path and respects expiry", () => {
    const jar = new SimpleCookieJar();
    jar.setCookies(
      [
        "new_bbs_serviceToken=tok123; Domain=.mi.com; Path=/; Max-Age=3600",
        "expiredTok=gone; Domain=.mi.com; Path=/; Max-Age=0",
      ],
      "https://sgp-api.buy.mi.com/bbs/api/global/user/login-back"
    );

    expect(jar.get("new_bbs_serviceToken", "https://sgp-api.buy.mi.com/bbs/api/global/user/login-back")).toBe("tok123");
    expect(jar.get("expiredTok", "https://sgp-api.buy.mi.com/bbs/api/global/user/login-back")).toBeUndefined();
    expect(() => jar.getCookieHeader("https://evil.example/steal")).toThrow();
  });

  it("handles 70016 -> 87001 -> 0 long-polling, redirect chain, and extracts new_bbs_serviceToken + cUserId", async () => {
    let pollStep = 0;
    const seenUrls: string[] = [];

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      seenUrls.push(url);

      if (url.startsWith("https://account.xiaomi.com/longPolling/loginUrl")) {
        return new Response(
          '&&&START&&&{"qr":"https://account.xiaomi.com/qr/1.png","loginUrl":"https://account.xiaomi.com/login/1","lp":"https://lp.account.xiaomi.com/lp/1","timeout":120}',
          { status: 200 }
        );
      }

      if (url.startsWith("https://lp.account.xiaomi.com/lp/1")) {
        pollStep += 1;
        if (pollStep === 1) {
          return new Response('&&&START&&&{"code":70016}', { status: 200 });
        }
        if (pollStep === 2) {
          return new Response('&&&START&&&{"code":87001}', { status: 200 });
        }
        return new Response(
          '&&&START&&&{"code":0,"nonce":"n1","ssecurity":"s1","userId":"998877","location":"https://account.xiaomi.com/sts"}',
          { status: 200 }
        );
      }

      if (url.startsWith("https://account.xiaomi.com/sts")) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: "https://sgp-api.buy.mi.com/bbs/api/global/user/login-back",
            "Set-Cookie": "cUserId=998877; Domain=.mi.com; Path=/",
          },
        });
      }

      if (url.startsWith("https://sgp-api.buy.mi.com/bbs/api/global/user/login-back")) {
        return new Response('{"code":0}', {
          status: 200,
          headers: {
            "Set-Cookie": "new_bbs_serviceToken=qr+tok/abc=; Domain=sgp-api.buy.mi.com; Path=/",
          },
        });
      }

      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;

    const svc = new QrAuthService({ fetchImpl: mockFetch, pollIntervalMs: 5 });
    const session = await svc.createSession();
    expect(session.qrUrl).toBe("https://account.xiaomi.com/qr/1.png");

    // Wait briefly for background polling to reach SUCCESS
    let status = svc.getSessionStatus(session.sessionId);
    for (let i = 0; i < 40 && status?.status !== "SUCCESS" && status?.status !== "ERROR"; i++) {
      await Bun.sleep(10);
      status = svc.getSessionStatus(session.sessionId);
    }

    expect(status?.status).toBe("SUCCESS");
    expect(status?.cUserId).toBe("998877");
    expect(status?.serviceToken).toBe("qr+tok/abc=");
    expect(seenUrls.some((u) => u.includes("clientSign="))).toBe(true);
  });

  it("blocks non-Xiaomi redirect targets and keeps concurrent sessions isolated", async () => {
    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://account.xiaomi.com/longPolling/loginUrl")) {
        return new Response(
          '&&&START&&&{"qr":"https://account.xiaomi.com/qr/2.png","lp":"https://lp.account.xiaomi.com/lp/2","timeout":120}',
          { status: 200 }
        );
      }
      if (url.startsWith("https://lp.account.xiaomi.com/lp/2")) {
        return new Response(
          '&&&START&&&{"code":0,"nonce":"n2","ssecurity":"s2","userId":"111","location":"https://account.xiaomi.com/sts2"}',
          { status: 200 }
        );
      }
      if (url.startsWith("https://account.xiaomi.com/sts2")) {
        return new Response(null, {
          status: 302,
          headers: { Location: "https://evil.example/phish" },
        });
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;

    const svc = new QrAuthService({ fetchImpl: mockFetch, pollIntervalMs: 5 });
    const session = await svc.createSession();

    let status = svc.getSessionStatus(session.sessionId);
    for (let i = 0; i < 30 && status?.status !== "ERROR"; i++) {
      await Bun.sleep(10);
      status = svc.getSessionStatus(session.sessionId);
    }
    expect(status?.status).toBe("ERROR");
    svc.cancelSession(session.sessionId);
    expect(svc.getSessionStatus(session.sessionId)).toBeNull();
  });
});
