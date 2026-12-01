import { createApp } from "./app";
import { validateProductionAuthConfig } from "./api/auth";
import { initDatabase } from "./db/schema";

const nodeEnv = process.env.NODE_ENV ?? "development";
const masterPassword = process.env.MASTER_PASSWORD ?? (nodeEnv === "production" ? "" : "admin12345678");
const jwtSecret = process.env.JWT_SECRET ?? (nodeEnv === "production" ? "" : "openmi_dev_secret_key_1234");
const port = Number(process.env.PORT ?? 3001);
const dbPath = process.env.DB_PATH ?? "openmi.sqlite";
const corsOrigin = process.env.CORS_ORIGIN ?? "*";

validateProductionAuthConfig({ nodeEnv, masterPassword, jwtSecret });

const db = initDatabase(dbPath);
const { app, scheduler } = createApp({
  db,
  masterPassword,
  jwtSecret,
  corsOrigin,
});

app.listen(port);
console.log(`[OpenMi v2] Daemon listening on http://0.0.0.0:${port} (db=${dbPath}, env=${nodeEnv})`);

const shutdown = () => {
  console.log("[OpenMi v2] Shutting down...");
  scheduler.stop();
  db.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
