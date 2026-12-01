import { useEffect, useRef, useState } from "react";
import { apiUrl } from "../lib/api";
import type { ExecutionLog } from "../lib/types";

export type SseStatus = "connecting" | "connected" | "disconnected";

export function useSSE(
  token: string | null,
  onLog: (log: ExecutionLog) => void,
  onUnauthorized?: () => void
): SseStatus {
  const [status, setStatus] = useState<SseStatus>(token ? "connecting" : "disconnected");
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;

  useEffect(() => {
    if (!token) {
      setStatus("disconnected");
      return;
    }

    let disposed = false;
    let attempt = 0;
    let controller = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = async () => {
      if (disposed) return;
      controller = new AbortController();
      setStatus("connecting");

      try {
        const res = await fetch(apiUrl("/api/logs/stream"), {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });

        if (res.status === 401) {
          disposed = true;
          setStatus("disconnected");
          onUnauthorizedRef.current?.();
          return;
        }

        if (!res.ok || !res.body) {
          throw new Error(`SSE HTTP ${res.status}`);
        }

        attempt = 0;
        setStatus("connected");
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!disposed) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line || line.startsWith(":")) continue;
            if (line.startsWith("data:")) {
              const payload = line.slice(5).trim();
              if (!payload) continue;
              try {
                const log = JSON.parse(payload) as ExecutionLog;
                onLog(log);
              } catch {
                // ignore malformed SSE chunk
              }
            }
          }
        }
      } catch {
        // Reconnect below unless disposed
      }

      if (!disposed) {
        setStatus("disconnected");
        attempt += 1;
        const backoffMs = Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4));
        retryTimer = setTimeout(connect, backoffMs);
      }
    };

    void connect();

    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      controller.abort();
    };
  }, [token, onLog]);

  return status;
}
