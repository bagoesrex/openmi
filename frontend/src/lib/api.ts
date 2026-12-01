import type {
  ExecutionLog,
  ExecutionRun,
  PublicAccount,
  QrSessionResponse,
  QrStatusResponse,
  SystemTelemetry,
  TimingMode,
} from "./types";

const BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, "") ?? "";

export function apiUrl(path: string): string {
  return `${BASE_URL}${path}`;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(
  path: string,
  token: string | null,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(apiUrl(path), { ...init, headers });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const errMsg =
      (json && typeof json.error === "string" && json.error) ||
      text ||
      `HTTP ${res.status}`;
    throw new ApiError(res.status, errMsg);
  }

  return (json ?? {}) as T;
}

export const api = {
  login(password: string) {
    return request<{ token: string }>("/api/auth/login", null, {
      method: "POST",
      body: JSON.stringify({ password }),
    });
  },
  verify(token: string) {
    return request<{ valid: boolean }>("/api/auth/verify", token);
  },
  getSystemStatus(token: string) {
    return request<SystemTelemetry>("/api/system/status", token);
  },
  probeSystem(token: string) {
    return request<SystemTelemetry>("/api/system/probe", token, { method: "POST" });
  },
  getAccounts(token: string) {
    return request<PublicAccount[]>("/api/accounts", token);
  },
  createAccount(
    token: string,
    payload: {
      label: string;
      cUserId?: string | null;
      serviceToken: string;
      proxyUrl?: string | null;
      autoApplyEnabled?: number;
      timingMode?: TimingMode;
      customTimings?: number[] | null;
    }
  ) {
    return request<PublicAccount>("/api/accounts", token, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  updateAccount(
    token: string,
    id: string,
    payload: {
      label?: string;
      cUserId?: string | null;
      serviceToken?: string;
      proxyUrl?: string | null;
      autoApplyEnabled?: number;
      timingMode?: TimingMode;
      customTimings?: number[] | null;
    }
  ) {
    return request<PublicAccount>(`/api/accounts/${id}`, token, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },
  deleteAccount(token: string, id: string) {
    return request<{ deleted: boolean }>(`/api/accounts/${id}`, token, { method: "DELETE" });
  },
  testAccount(token: string, id: string) {
    return request<PublicAccount>(`/api/accounts/${id}/test`, token, { method: "POST" });
  },
  testBurst(token: string, id: string) {
    return request<ExecutionRun>(`/api/accounts/${id}/test-burst`, token, { method: "POST" });
  },
  applyNow(token: string, id: string, mode: "single" | "burst" = "single") {
    return request<ExecutionRun>(`/api/accounts/${id}/apply-now`, token, {
      method: "POST",
      body: JSON.stringify({ mode }),
    });
  },
  createQrSession(token: string) {
    return request<QrSessionResponse>("/api/accounts/qr/session", token, { method: "POST" });
  },
  getQrStatus(token: string, sessionId: string) {
    return request<QrStatusResponse>(`/api/accounts/qr/session/${sessionId}/status`, token);
  },
  cancelQrSession(token: string, sessionId: string) {
    return request<{ cancelled: boolean }>(`/api/accounts/qr/session/${sessionId}`, token, {
      method: "DELETE",
    });
  },
  getLogs(token: string) {
    return request<ExecutionLog[]>("/api/logs?limit=100", token);
  },
  clearLogs(token: string) {
    return request<{ cleared: boolean }>("/api/logs", token, { method: "DELETE" });
  },
  getRuns(token: string) {
    return request<ExecutionRun[]>("/api/runs?limit=30", token);
  },
  clearRuns(token: string) {
    return request<{ cleared: boolean }>("/api/runs", token, { method: "DELETE" });
  },
  getRunReport(token: string, runId: string) {
    return request<{ run: ExecutionRun; markdown: string }>(`/api/runs/${runId}/report`, token);
  },
};
