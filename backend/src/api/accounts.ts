import { Elysia, t } from "elysia";
import type { createAccountRepo, createLogRepo } from "../db/repository";
import type { Account, TimingMode } from "../domain/types";
import { logBroadcaster } from "../services/broadcaster";
import { redactSecretText, redactToken } from "../services/runs";
import type { SchedulerController } from "../services/scheduler";
import { checkUserState, validateProxyUrl } from "../services/xiaomi/client";
import { generateDeviceId } from "../services/xiaomi/burst";
import type { QrAuthService } from "../services/xiaomi/qr-auth";
import { evaluateAccountStatus } from "../services/xiaomi/state-machine";

type AccountRepo = ReturnType<typeof createAccountRepo>;
type LogRepo = ReturnType<typeof createLogRepo>;

export function toPublicAccount(acc: Account) {
  return {
    id: acc.id,
    label: acc.label,
    cUserId: acc.cUserId,
    serviceTokenMasked: redactToken(acc.serviceToken),
    proxyUrl: acc.proxyUrl,
    sessionValid: acc.sessionValid,
    accountStatus: acc.accountStatus,
    deadlineFormat: acc.deadlineFormat,
    lastApplyResult: acc.lastApplyResult,
    autoApplyEnabled: acc.autoApplyEnabled,
    timingMode: acc.timingMode,
    customTimings: acc.customTimings,
    createdAt: acc.createdAt,
    updatedAt: acc.updatedAt,
  };
}

function validateCustomTimings(timings: number[] | null | undefined): number[] | null {
  if (!timings || timings.length === 0) return null;
  const cleaned = timings
    .filter((n) => typeof n === "number" && Number.isFinite(n) && n >= 55 && n <= 61)
    .map((n) => Math.round(n * 1000) / 1000)
    .sort((a, b) => a - b)
    .slice(0, 10);
  if (cleaned.length !== timings.length) {
    throw new Error("customTimings values must be numbers between 55.0 and 61.0");
  }
  return cleaned;
}

export function createAccountRoutes(options: {
  accountRepo: AccountRepo;
  logRepo: LogRepo;
  scheduler: SchedulerController;
  qrAuth: QrAuthService;
  xiaomiBaseUrl?: string;
}) {
  const { accountRepo, logRepo, scheduler, qrAuth, xiaomiBaseUrl } = options;

  return new Elysia({ prefix: "/api/accounts" })
    .get("/", () => {
      return accountRepo.getAll().map(toPublicAccount);
    })
    .post(
      "/",
      ({ body, set }) => {
        try {
          const proxyUrl = validateProxyUrl(body.proxyUrl);
          const customTimings = validateCustomTimings(body.customTimings);
          const timingMode = (body.timingMode ?? "adaptive") as TimingMode;
          const acc = accountRepo.create({
            label: body.label.trim(),
            cUserId: body.cUserId?.trim() || null,
            serviceToken: body.serviceToken.trim(),
            proxyUrl,
            autoApplyEnabled: body.autoApplyEnabled ?? 1,
            timingMode,
            customTimings,
          });
          return toPublicAccount(acc);
        } catch (err) {
          set.status = 400;
          return { error: err instanceof Error ? err.message : "Invalid account payload" };
        }
      },
      {
        body: t.Object({
          label: t.String({ minLength: 1 }),
          cUserId: t.Optional(t.Nullable(t.String())),
          serviceToken: t.String({ minLength: 1 }),
          proxyUrl: t.Optional(t.Nullable(t.String())),
          autoApplyEnabled: t.Optional(t.Number()),
          timingMode: t.Optional(
            t.Union([t.Literal("adaptive"), t.Literal("legacy_asia"), t.Literal("custom")])
          ),
          customTimings: t.Optional(t.Nullable(t.Array(t.Number()))),
        }),
      }
    )
    .put(
      "/:id",
      ({ params, body, set }) => {
        try {
          const existing = accountRepo.getById(params.id);
          if (!existing) {
            set.status = 404;
            return { error: "Account not found" };
          }
          const proxyUrl =
            body.proxyUrl !== undefined ? validateProxyUrl(body.proxyUrl) : undefined;
          const customTimings =
            body.customTimings !== undefined
              ? validateCustomTimings(body.customTimings)
              : undefined;
          const nextToken = body.serviceToken?.trim();
          const updated = accountRepo.update(params.id, {
            label: body.label?.trim(),
            cUserId:
              body.cUserId !== undefined ? body.cUserId?.trim() || null : undefined,
            serviceToken: nextToken || undefined,
            sessionValid: nextToken ? 1 : undefined,
            proxyUrl,
            autoApplyEnabled: body.autoApplyEnabled,
            timingMode: body.timingMode as TimingMode | undefined,
            customTimings,
          });
          return updated ? toPublicAccount(updated) : { error: "Account not found" };
        } catch (err) {
          set.status = 400;
          return { error: err instanceof Error ? err.message : "Invalid update payload" };
        }
      },
      {
        body: t.Object({
          label: t.Optional(t.String({ minLength: 1 })),
          cUserId: t.Optional(t.Nullable(t.String())),
          serviceToken: t.Optional(t.String()),
          proxyUrl: t.Optional(t.Nullable(t.String())),
          autoApplyEnabled: t.Optional(t.Number()),
          timingMode: t.Optional(
            t.Union([t.Literal("adaptive"), t.Literal("legacy_asia"), t.Literal("custom")])
          ),
          customTimings: t.Optional(t.Nullable(t.Array(t.Number()))),
        }),
      }
    )
    .delete("/:id", ({ params, set }) => {
      const removed = accountRepo.delete(params.id);
      if (!removed) {
        set.status = 404;
        return { error: "Account not found" };
      }
      return { deleted: true };
    })
    .post("/:id/test", async ({ params, set }) => {
      const acc = accountRepo.getById(params.id);
      if (!acc) {
        set.status = 404;
        return { error: "Account not found" };
      }
      try {
        const res = await checkUserState(acc, {
          deviceId: generateDeviceId(),
          timeoutMs: 5000,
          baseUrl: xiaomiBaseUrl,
        });
        const ev = evaluateAccountStatus(res.parsed);
        const updated = accountRepo.update(acc.id, {
          sessionValid: ev.sessionValid ? 1 : 0,
          accountStatus: ev.status,
          deadlineFormat: ev.deadlineFormat,
        });
        const log = logRepo.insert({
          accountId: acc.id,
          timestamp: Date.now(),
          action: "CHECK_STATE",
          resultCode: res.parsed.code,
          message: `[${acc.label}] Test Status -> ${ev.status} (${ev.message})`,
          rawPayload: redactSecretText(res.rawBody.slice(0, 300), [acc.serviceToken]),
        });
        logBroadcaster.broadcast(log);
        return toPublicAccount(updated!);
      } catch (err) {
        set.status = 502;
        const msg = redactSecretText(
          err instanceof Error ? err.message : "Failed to reach Xiaomi API",
          [acc.serviceToken]
        );
        const log = logRepo.insert({
          accountId: acc.id,
          timestamp: Date.now(),
          action: "CHECK_STATE_ERROR",
          message: `[${acc.label}] Test Status failed: ${msg}`,
          errorDetails: msg,
        });
        logBroadcaster.broadcast(log);
        return { error: msg };
      }
    })
    .post("/:id/test-burst", async ({ params, set }) => {
      try {
        return await scheduler.triggerDryRun(params.id);
      } catch (err) {
        set.status = err instanceof Error && err.message === "Account not found" ? 404 : 500;
        return { error: err instanceof Error ? err.message : "Dry-run failed" };
      }
    })
    .post(
      "/:id/apply-now",
      async ({ params, body, set }) => {
        try {
          const mode = body?.mode === "burst" ? "burst" : "single";
          return await scheduler.triggerApplyNow(params.id, mode);
        } catch (err) {
          set.status = err instanceof Error && err.message === "Account not found" ? 404 : 500;
          return { error: err instanceof Error ? err.message : "Manual apply failed" };
        }
      },
      {
        body: t.Optional(
          t.Object({
            mode: t.Optional(t.Union([t.Literal("single"), t.Literal("burst")])),
          })
        ),
      }
    )
    .post("/qr/session", async ({ set }) => {
      try {
        return await qrAuth.createSession();
      } catch (err) {
        set.status = 502;
        return { error: err instanceof Error ? err.message : "Failed to initialize QR session" };
      }
    })
    .get("/qr/session/:sessionId/status", ({ params, set }) => {
      const status = qrAuth.getSessionStatus(params.sessionId);
      if (!status) {
        set.status = 404;
        return { error: "QR session not found" };
      }
      return status;
    })
    .delete("/qr/session/:sessionId", ({ params }) => {
      qrAuth.cancelSession(params.sessionId);
      return { cancelled: true };
    });
}
