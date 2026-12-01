import assert from "node:assert/strict";
import { chromium } from "playwright";

// Serve the production build on loopback. API fixtures keep this test independent of Xiaomi and SQLite.
const dist = new URL("../../frontend/dist/", import.meta.url);
if (!(await Bun.file(new URL("index.html", dist)).exists())) throw new Error("Build the frontend first");
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path !== "/" && !/^\/assets\/[\w.-]+$/.test(path)) return new Response(null, { status: 404 });
    return new Response(Bun.file(new URL(path === "/" ? "index.html" : path.slice(1), dist)));
  },
});

try {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => localStorage.setItem("openmi_token", "dashboard-test"));
    let created = 0;
    let streamAttempts = 0;
    const deleted = new Set<string>();
    const late = Promise.withResolvers<void>();
    await page.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/logs/stream")) {
        assert.equal(new URL(route.request().url()).search, "");
        assert.equal(route.request().headers().authorization, "Bearer dashboard-test");
        if (++streamAttempts === 1) return route.fulfill({ status: 503 });
        const log = { id: 1, timestamp: 1, action: "CONNECTED", message: "Stream recovered" };
        return route.fulfill({ contentType: "text/event-stream", body: `: connected\n\ndata: ${JSON.stringify(log)}\n\n` });
      }
      if (path.endsWith("/qr/session")) {
        const id = String(++created);
        if (id === "1") {
          await late.promise;
        }
        return route.fulfill({ json: { sessionId: id, qrUrl: "/qr-fixture", timeout: 60 } });
      }
      if (route.request().method() === "DELETE") {
        deleted.add(path.split("/").pop()!);
        return route.fulfill({ json: { success: true } });
      }
      if (path.endsWith("/2/status")) return route.fulfill({ status: 404 });
      if (path.endsWith("/3/status")) {
        return route.fulfill({ json: { status: "SUCCESS", cUserId: "fixture1234", serviceToken: "fixture" } });
      }
      return route.fulfill({ json: [] });
    });

    await page.goto(server.url.href);
    await page.getByText("Stream recovered").waitFor();
    const firstRequest = page.waitForRequest(request => request.url().endsWith("/qr/session"));
    await page.getByRole("button", { name: "Add Account" }).click();
    await firstRequest;
    await page.getByRole("button", { name: "Close modal" }).click();
    const cancellation = page.waitForResponse(response =>
      response.url().endsWith("/qr/session/1") && response.request().method() === "DELETE");
    late.resolve();
    await cancellation;

    await page.getByRole("button", { name: "Add Account" }).click();
    await page.getByText("QR Expired").waitFor();
    await page.getByRole("button", { name: "Refresh", exact: true }).last().click();
    const label = page.getByPlaceholder("e.g. Personal Phone (Xiaomi 14)").first();
    await label.fill("My test phone");
    await page.getByText("Scan Approved!").waitFor();
    assert.equal(await label.inputValue(), "My test phone");
    assert.equal(created, 3);
    assert.deepEqual([...deleted].sort(), ["1", "2"]);
    console.log("Passed QR close during creation, restart, refresh and approval in Chromium");
  } finally {
    await browser.close();
  }
} finally {
  server.stop(true);
}
