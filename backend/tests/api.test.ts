import { describe, expect, it, beforeAll, spyOn } from "bun:test";
import { createApp } from "../src/app";
import { initDb } from "../src/db/client";

describe("Elysia REST API", () => {
  let app: any;
  const masterPassword = "test-master-password";

  beforeAll(() => {
    process.env.MASTER_PASSWORD = masterPassword;
    process.env.JWT_SECRET = "super-secret-jwt-key";
    const db = initDb(":memory:");
    app = createApp(db);
  });

  it("should reject unauthorized requests to /api/accounts", async () => {
    const res = await app.handle(new Request("http://localhost/api/accounts"));
    expect(res.status).toBe(401);
  });

  it("should reject invalid login attempt", async () => {
    const res = await app.handle(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "wrong-password" }),
      })
    );
    expect(res.status).toBe(401);
  });

  it("should authenticate with MASTER_PASSWORD and return JWT", async () => {
    const res = await app.handle(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: masterPassword }),
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.token).toBeDefined();

    // Access protected route with Bearer token
    const accRes = await app.handle(
      new Request("http://localhost/api/accounts", {
        headers: { Authorization: `Bearer ${json.token}` },
      })
    );
    expect(accRes.status).toBe(200);
    const accounts = await accRes.json();
    expect(Array.isArray(accounts)).toBe(true);

    // Create a new account
    const createRes = await app.handle(
      new Request("http://localhost/api/accounts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${json.token}`,
        },
        body: JSON.stringify({
          label: "API Account",
          region: "global",
          cUserId: "998877",
          serviceToken: "token_12345",
          proxyUrl: "http://127.0.0.1:8080",
        }),
      })
    );
    expect(createRes.status).toBe(200);
    const created = await createRes.json();
    expect(created.id).toBeDefined();
    expect(created.label).toBe("API Account");
    expect(created.timingMode).toBe("asia");

    // Test burst dry-run endpoint: POST /api/accounts/:id/test-burst
    const testBurstRes = await app.handle(
      new Request(`http://localhost/api/accounts/${created.id}/test-burst`, {
        method: "POST",
        headers: { Authorization: `Bearer ${json.token}` },
      })
    );
    expect(testBurstRes.status).toBe(200);
    const burstData = await testBurstRes.json();
    expect(burstData.success).toBe(true);
    expect(burstData.profile).toBe("asia");

    // Fetch accounts again
    const accListRes = await app.handle(
      new Request("http://localhost/api/accounts", {
        headers: { Authorization: `Bearer ${json.token}` },
      })
    );
    const list = await accListRes.json();
    expect(list.length).toBe(1);

    // Fetch logs
    const logsRes = await app.handle(
      new Request("http://localhost/api/logs", {
        headers: { Authorization: `Bearer ${json.token}` },
      })
    );
    expect(logsRes.status).toBe(200);

    // Test permanent log clearing: DELETE /api/logs
    const clearRes = await app.handle(
      new Request("http://localhost/api/logs", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${json.token}` },
      })
    );
    expect(clearRes.status).toBe(200);
    const clearJson = await clearRes.json();
    expect(clearJson.success).toBe(true);

    // Verify logs are now empty
    const logsAfterClear = await app.handle(
      new Request("http://localhost/api/logs", {
        headers: { Authorization: `Bearer ${json.token}` },
      })
    );
    const emptyLogs = await logsAfterClear.json();
    expect(emptyLogs.length).toBe(0);

  });

  it("creates, polls and cancels a QR session without external services", async () => {
    const login = await app.handle(new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: masterPassword }),
    }));
    const json = await login.json();
    const upstream = spyOn(globalThis, "fetch").mockImplementation((async (input, init) => {
      if (String(input).includes("/longPolling/loginUrl?")) {
        return Response.json({ qr: "https://account.xiaomi.com/qr", lp: "https://account.xiaomi.com/lp/" });
      }
      if (String(input) !== "https://account.xiaomi.com/lp/" || !init?.signal) throw new Error("Unexpected QR request");
      return new Promise<Response>((_, reject) =>
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true })
      );
    }) as typeof fetch);
    try {
      // QR Session endpoints
      const qrSessionRes = await app.handle(
        new Request("http://localhost/api/accounts/qr/session", {
          method: "POST",
          headers: { Authorization: `Bearer ${json.token}` },
        })
      );
      expect(qrSessionRes.status).toBe(200);
      const qrData = await qrSessionRes.json();
      expect(qrData.sessionId).toBeDefined();
      expect(qrData.qrUrl).toContain("account.xiaomi.com");

      // QR Status check
      const qrStatusRes = await app.handle(
        new Request(`http://localhost/api/accounts/qr/session/${qrData.sessionId}/status`, {
          headers: { Authorization: `Bearer ${json.token}` },
        })
      );
      expect(qrStatusRes.status).toBe(200);
      const qrStatus = await qrStatusRes.json();
      expect(qrStatus.status).toBe("WAITING");

      // QR Status check for invalid session
      const qrInvalidRes = await app.handle(
        new Request("http://localhost/api/accounts/qr/session/unknown-session-id/status", {
          headers: { Authorization: `Bearer ${json.token}` },
        })
      );
      expect(qrInvalidRes.status).toBe(404);
      const cancelled = await app.handle(new Request(`http://localhost/api/accounts/qr/session/${qrData.sessionId}`, {
        method: "DELETE", headers: { Authorization: `Bearer ${json.token}` },
      }));
      expect(cancelled.status).toBe(200);
      expect((await app.handle(new Request(`http://localhost/api/accounts/qr/session/${qrData.sessionId}/status`, {
        headers: { Authorization: `Bearer ${json.token}` },
      }))).status).toBe(404);
    } finally {
      upstream.mockRestore();
    }
  });
});
