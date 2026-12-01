import type { ExecutionLog } from "../domain/types";

type LogListener = (log: ExecutionLog) => void;

class LogBroadcaster {
  private listeners = new Set<LogListener>();

  subscribe(listener: LogListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  broadcast(log: ExecutionLog): void {
    for (const listener of this.listeners) {
      try {
        listener(log);
      } catch {
        // isolate failing subscriber
      }
    }
  }

  subscriberCount(): number {
    return this.listeners.size;
  }
}

export const logBroadcaster = new LogBroadcaster();
