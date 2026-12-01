import { Elysia } from "elysia";
import { cors } from "@elysiajs/cors";
import { Database } from "bun:sqlite";
import { authPlugin } from "./api/auth";
import { createAccountsApi } from "./api/accounts";
import { createLogsApi } from "./api/logs";

export function createApp(db: Database) {
  const corsOriginEnv = process.env.CORS_ORIGIN;
  let corsOrigin: any = true;
  if (corsOriginEnv && corsOriginEnv !== "*") {
    corsOrigin = corsOriginEnv.includes(",")
      ? corsOriginEnv.split(",").map((s) => s.trim())
      : corsOriginEnv.trim();
  }

  return new Elysia()
    .use(
      cors({
        origin: corsOrigin, // Reflect incoming origin by default or restrict to configured domains
        methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization"],
        credentials: true,
      })
    )
    .onError(({ code, error, set, route }) => {
      const production = process.env.NODE_ENV === "production";
      const message = error instanceof Error ? error.message : "Request failed";
      console.error(`[OpenMi Error] code=${code}`, production ? {
        timestamp: Date.now(),
        route,
        name: error instanceof Error ? error.name : code,
        stack: error instanceof Error ? error.stack?.split("\n").filter(line => line.trimStart().startsWith("at ")).join("\n") : undefined,
      } : error);

      if (code === "VALIDATION") {
        set.status = 400;
        return {
          error: "Validation failed",
          details: production ? undefined : message,
        };
      }

      if (code === "NOT_FOUND") {
        set.status = 404;
        return { error: "Route not found" };
      }

      // Check for auth errors
      if (set.status === 401) {
        set.status = 401;
        return { error: message };
      }

      set.status = 500;
      return {
        error: "Internal server error",
        message: production ? undefined : message,
        stack: !production && error instanceof Error ? error.stack : undefined,
      };
    })
    .get("/api/health", () => ({ status: "ok", timestamp: Date.now() }))
    .use(authPlugin)
    .use(createAccountsApi(db))
    .use(createLogsApi(db));
}
