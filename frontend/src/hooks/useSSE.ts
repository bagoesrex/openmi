import { useState, useEffect } from "react";
import type { ExecutionLog } from "../types";
import { fetchRecentLogs, openLogStream, clearAllLogs } from "../lib/api";

export function useSSE(token: string | null) {
  const [logs, setLogs] = useState<ExecutionLog[]>([]);
  const [isConnected, setIsConnected] = useState<boolean>(false);

  // Initial load of history
  useEffect(() => {
    if (!token) return;
    fetchRecentLogs(60)
      .then((history) => {
        setLogs(history);
      })
      .catch((err) => {
        console.error("Failed to load log history:", err);
      });
  }, [token]);

  // Connect to SSE stream
  useEffect(() => {
    if (!token) {
      setIsConnected(false);
      return;
    }
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;

    async function connect(activeToken: string) {
      try {
        const reader = await openLogStream(activeToken, controller.signal);
        try {
          if (controller.signal.aborted) return;
          setIsConnected(true);
          let pending = "";
          while (!controller.signal.aborted) {
            const { value, done } = await reader.read();
            if (done || controller.signal.aborted) break;
            // OpenMi sends one JSON data line per event. A network chunk may split any line.
            const lines = (pending + value).split("\n");
            pending = lines.pop()!;
            for (const line of lines) {
              if (!line.startsWith("data:")) continue;
              const log: ExecutionLog = JSON.parse(line.slice(5));
              setLogs(prev => [log, ...prev.slice(0, 99)]);
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      } catch {
        // The dev proxy and backend can restart independently.
      } finally {
        if (!controller.signal.aborted) {
          setIsConnected(false);
          retry = setTimeout(() => void connect(activeToken), 3000);
        }
      }
    }
    void connect(token);
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [token]);

  const clearLogs = async () => {
    try {
      await clearAllLogs();
    } catch (err) {
      console.error("Failed to clear logs on server:", err);
    } finally {
      setLogs([]);
    }
  };

  return {
    logs,
    isConnected,
    clearLogs,
  };
}
