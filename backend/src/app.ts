import type { Database } from "bun:sqlite";
import { cors } from "@elysiajs/cors";
import { jwt } from "@elysiajs/jwt";
import { Elysia } from "elysia";
import { createAccountRoutes } from "./api/accounts";
import { createAuthRoutes, verifyBearerHeader } from "./api/auth";
import { createLogRoutes } from "./api/logs";
import { createRunRoutes } from "./api/runs";
import { createSystemRoutes } from "./api/system";
import { createAccountRepo, createLogRepo, createRunRepo } from "./db/repository";
import { logBroadcaster } from "./services/broadcaster";
import { startScheduler } from "./services/scheduler";
import { QrAuthService } from "./services/xiaomi/qr-auth";

export interface AppOptions {
  db: Database;
  masterPassword: string;
  jwtSecret: string;
  corsOrigin?: string;
  xiaomiBaseUrl?: string;
  disableSchedulerLoop?: boolean;
  qrAuth?: QrAuthService;
}

export function createApp(options: AppOptions) {
  const accountRepo = createAccountRepo(options.db);
  const runRepo = createRunRepo(options.db);
  const logRepo = createLogRepo(options.db);

  const qrAuth = options.qrAuth ?? new QrAuthService();
  qrAuth.setEventHandler((ev) => {
    const entry = logRepo.insert({
      timestamp: Date.now(),
      action: ev.action,
      resultCode: ev.resultCode,
      message: ev.message,
      rawPayload: ev.rawPayload ?? null,
      errorDetails: ev.errorDetails ?? null,
    });
    logBroadcaster.broadcast(entry);
  });

  const scheduler = startScheduler(
    options.db,
    { accountRepo, runRepo, logRepo },
    {
      baseUrl: options.xiaomiBaseUrl,
      disableBackgroundLoop: options.disableSchedulerLoop,
    }
  );

  const corsOrigins =
    !options.corsOrigin || options.corsOrigin.trim() === "*"
      ? true
      : options.corsOrigin.split(",").map((s) => s.trim());

  const protectedRoutes = new Elysia()
    .use(jwt({ name: "jwt", secret: options.jwtSecret, exp: "7d" }))
    .onBeforeHandle(async ({ headers, jwt, set }) => {
      const payload = await verifyBearerHeader(headers.authorization, (tok) => jwt.verify(tok));
      if (!payload) {
        set.status = 401;
        return { error: "Unauthorized" };
      }
    })
    .use(createSystemRoutes({ scheduler, xiaomiBaseUrl: options.xiaomiBaseUrl }))
    .use(
      createAccountRoutes({
        accountRepo,
        logRepo,
        scheduler,
        qrAuth,
        xiaomiBaseUrl: options.xiaomiBaseUrl,
      })
    )
    .use(createLogRoutes({ logRepo }))
    .use(createRunRoutes({ runRepo, accountRepo }));

  const app = new Elysia()
    .use(
      cors({
        origin: corsOrigins,
        credentials: true,
        allowedHeaders: ["Content-Type", "Authorization"],
        methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
      })
    )
    .get("/api/health", () => ({
      status: "ok",
      version: 2,
      uptimeSec: Math.floor(process.uptime()),
    }))
    .use(
      createAuthRoutes({
        masterPassword: options.masterPassword,
        jwtSecret: options.jwtSecret,
      })
    )
    .use(protectedRoutes);

  return { app, scheduler, accountRepo, runRepo, logRepo };
}
