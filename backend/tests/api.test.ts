import { describe, expect, it } from "bun:test";
import { createApp } from "../src/app";
import { validateProductionAuthConfig } from "../src/api/auth";
import { initDatabase } from "../src/db/schema";

describe("Elysia REST API, JWT Auth, SSE Stream & Run Reports", () => {
  it("enforces production auth secret hardening", () => {
    expect(() =>
      validateProductionAuthConfig({
        nodeEnv: "production",
        masterPassword: "admin",
        jwtSecret: "openmi_dev_secret",
      })
    ).toThrow();

    expect(() =>
      validateProductionAuthConfig({
        nodeEnv: "production",
        masterPassword: "short",
        jwtSecret: "sufficiently-long-jwt-secret",
      })
    ).toThrow();

    expect(() =>
      validateProductionAuthConfig({
        nodeEnv: "production",
        masterPassword: "strong-password-1234",
        jwtSecret: "strong-jwt-secret-1234",
      })
    ).not.toThrow();
  });

  it("handles auth, proxy validation, account CRUD, dry-run burst, apply-now, redacted report, and SSE stream", async () => {
    const xiaomiMock = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname.endsWith("/bl-switch/value")) {
          return new Response('{"code":0,"data":1}', { status: 200 });
        }
        if (url.pathname.endsWith("/user/bl-switch/state")) {
          const cookie = req.headers.get("cookie") || "";
          return new Response(
            JSON.stringify({ code: 0, data: { is_pass: 4, button_state: 1 }, echo: cookie }),
            { status: 200 }
          );
        }
        if (url.pathname.endsWith("/apply/bl-auth")) {
          return new Response('{"code":0,"data":{"apply_result":3}}', { status: 200 });
        }
        return new Response("404", { status: 404 });
      },
    });

    const db = initDatabase(":memory:");
    const { app, scheduler } = createApp({
      db,
      masterPassword: "test-master-password",
      jwtSecret: "test-jwt-secret-value-123",
      xiaomiBaseUrl: `http://127.0.0.1:${xiaomiMock.port}`,
      disableSchedulerLoop: true,
    });

    try {
      // Health is public
      const healthRes = await app.handle(new Request("http://localhost/api/health"));
      expect(healthRes.status).toBe(200);

      // Protected endpoints reject missing JWT
      const unauth = await app.handle(new Request("http://localhost/api/accounts"));
      expect(unauth.status).toBe(401);

      const unauthSse = await app.handle(new Request("http://localhost/api/logs/stream"));
      expect(unauthSse.status).toBe(401);

      // Login
      const loginRes = await app.handle(
        new Request("http://localhost/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: "test-master-password" }),
        })
      );
      expect(loginRes.status).toBe(200);
      const { token } = (await loginRes.json()) as { token: string };
      expect(typeof token).toBe("string");

      const authHeaders = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      };

      // Reject socks5:// proxy
      const badProxy = await app.handle(
        new Request("http://localhost/api/accounts", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            label: "BadProxy",
            serviceToken: "secretTokenValue+123=",
            proxyUrl: "socks5://127.0.0.1:1080",
          }),
        })
      );
      expect(badProxy.status).toBe(400);

      // Create valid manual account without cUserId
      const rawToken = "secretTokenValue+123456/XYZ=";
      const createRes = await app.handle(
        new Request("http://localhost/api/accounts", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            label: "MainGlobal",
            serviceToken: rawToken,
            timingMode: "adaptive",
          }),
        })
      );
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as { id: string; serviceTokenMasked: string };
      expect(created.serviceTokenMasked).toBe("secr...XYZ=");
      expect(JSON.stringify(created)).not.toContain(rawToken);

      // Test status
      const testRes = await app.handle(
        new Request(`http://localhost/api/accounts/${created.id}/test`, {
          method: "POST",
          headers: authHeaders,
        })
      );
      expect(testRes.status).toBe(200);
      const tested = (await testRes.json()) as { accountStatus: string };
      expect(tested.accountStatus).toBe("READY");

      const logsRes = await app.handle(
        new Request("http://localhost/api/logs?limit=20", {
          headers: { Authorization: `Bearer ${token}` },
        })
      );
      expect(logsRes.status).toBe(200);
      const logsText = await logsRes.text();
      expect(logsText).not.toContain(rawToken);
      expect(logsText).not.toContain(encodeURIComponent(rawToken));

      // Apply-now burst anchors targetMidnightMs near the burst window
      const burstApplyRes = await app.handle(
        new Request(`http://localhost/api/accounts/${created.id}/apply-now`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ mode: "burst" }),
        })
      );
      expect(burstApplyRes.status).toBe(200);
      const burstRun = (await burstApplyRes.json()) as {
        targetMidnightMs: number;
        startedAt: number;
        shots: unknown[];
      };
      expect(burstRun.shots.length).toBeGreaterThanOrEqual(1);
      expect(Math.abs(burstRun.targetMidnightMs - burstRun.startedAt)).toBeLessThan(15_000);

      // Apply-now single
      const applyRes = await app.handle(
        new Request(`http://localhost/api/accounts/${created.id}/apply-now`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ mode: "single" }),
        })
      );
      expect(applyRes.status).toBe(200);
      const applyRun = (await applyRes.json()) as { id: string; finalVerdict: string };
      expect(applyRun.finalVerdict).toBe("QUOTA_EXHAUSTED");

      // Redacted debug report
      const reportRes = await app.handle(
        new Request(`http://localhost/api/runs/${applyRun.id}/report`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      );
      expect(reportRes.status).toBe(200);
      const reportJson = (await reportRes.json()) as {
        run: { id: string };
        markdown: string;
      };
      expect(reportJson.run.id).toBe(applyRun.id);
      expect(reportJson.markdown).toContain("MainGlobal");
      expect(reportJson.markdown).not.toContain(rawToken);

      // SSE stream headers & initial comment
      const sseRes = await app.handle(
        new Request("http://localhost/api/logs/stream", {
          headers: { Authorization: `Bearer ${token}` },
        })
      );
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
      expect(sseRes.headers.get("x-accel-buffering")).toBe("no");
      const reader = sseRes.body!.getReader();
      const firstChunk = await reader.read();
      const text = new TextDecoder().decode(firstChunk.value);
      expect(text).toContain(": connected");
      await reader.cancel();
    } finally {
      scheduler.stop();
      xiaomiMock.stop(true);
    }
  });
});
