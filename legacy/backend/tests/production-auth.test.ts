import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("production refuses missing credentials and the published development defaults", () => {
  const cwd = fileURLToPath(new URL("../", import.meta.url));
  for (const [password, secret, invalidKey] of [
    ["", "private-test-key", "MASTER_PASSWORD"],
    ["admin", "private-test-key", "MASTER_PASSWORD"],
    ["private-test-password", "", "JWT_SECRET"],
    ["private-test-password", "openmi-default-secret-change-me", "JWT_SECRET"],
    ["private-test-password", "private-test-key", ""],
  ]) {
    const result = Bun.spawnSync([process.execPath, "-e", "await import('./src/api/auth.ts')"], {
      cwd,
      env: { ...process.env, NODE_ENV: "production", MASTER_PASSWORD: password, JWT_SECRET: secret },
    });
    expect(result.exitCode === 0).toBe(!invalidKey);
    if (invalidKey) expect(result.stderr.toString()).toContain(invalidKey);
  }
});
