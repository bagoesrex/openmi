import { Elysia, t } from "elysia";
import { jwt } from "@elysiajs/jwt";

const WEAK_VALUES = new Set(["", "admin", "password", "openmi_dev_secret", "changeme", "123456"]);

export function validateProductionAuthConfig(cfg: {
  nodeEnv?: string;
  masterPassword?: string;
  jwtSecret?: string;
}): void {
  if (cfg.nodeEnv !== "production") return;
  const pwd = (cfg.masterPassword ?? "").trim();
  const secret = (cfg.jwtSecret ?? "").trim();
  if (pwd.length < 12 || WEAK_VALUES.has(pwd)) {
    throw new Error("MASTER_PASSWORD must be at least 12 characters and non-default in production");
  }
  if (secret.length < 12 || WEAK_VALUES.has(secret)) {
    throw new Error("JWT_SECRET must be at least 12 characters and non-default in production");
  }
}

export async function verifyBearerHeader(
  authHeader: string | undefined,
  verifyFn: (token: string) => Promise<false | Record<string, unknown>>
): Promise<Record<string, unknown> | null> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  const payload = await verifyFn(token);
  return payload || null;
}

export function createAuthRoutes(options: { masterPassword: string; jwtSecret: string }) {
  return new Elysia({ prefix: "/api/auth" })
    .use(jwt({ name: "jwt", secret: options.jwtSecret, exp: "7d" }))
    .post(
      "/login",
      async ({ body, jwt, set }) => {
        if (body.password !== options.masterPassword) {
          set.status = 401;
          return { error: "Invalid master password" };
        }
        const token = await jwt.sign({ role: "admin" });
        return { token };
      },
      {
        body: t.Object({
          password: t.String({ minLength: 1 }),
        }),
      }
    )
    .get("/verify", async ({ headers, jwt, set }) => {
      const payload = await verifyBearerHeader(headers.authorization, (tok) => jwt.verify(tok));
      if (!payload) {
        set.status = 401;
        return { valid: false, error: "Unauthorized" };
      }
      return { valid: true, role: payload.role ?? "admin" };
    });
}
