import { Elysia } from "elysia";
import type { createLogRepo } from "../db/repository";
import { logBroadcaster } from "../services/broadcaster";

type LogRepo = ReturnType<typeof createLogRepo>;

export function createLogRoutes(options: { logRepo: LogRepo }) {
  const { logRepo } = options;

  return new Elysia({ prefix: "/api/logs" })
    .get("/", ({ query }) => {
      const limit = Math.min(200, Math.max(1, Number(query.limit) || 100));
      return logRepo.getRecent(limit);
    })
    .delete("/", () => {
      logRepo.clearAll();
      return { cleared: true };
    })
    .get("/stream", ({ request, server }) => {
      (server as { timeout?: (req: Request, seconds: number) => void } | null)?.timeout?.(
        request,
        0
      );

      const encoder = new TextEncoder();
      let unsubscribe: (() => void) | null = null;
      let pingTimer: ReturnType<typeof setInterval> | null = null;
      const cleanup = () => {
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
      };

      const stream = new ReadableStream({
        start(controller) {
          try {
            controller.enqueue(encoder.encode(": connected\n\n"));
          } catch {
            cleanup();
            return;
          }
          unsubscribe = logBroadcaster.subscribe((log) => {
            try {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(log)}\n\n`));
            } catch {
              cleanup();
            }
          });
          pingTimer = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(": ping\n\n"));
            } catch {
              cleanup();
            }
          }, 15_000);
        },
        cancel() {
          cleanup();
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    });
}
