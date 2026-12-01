import type { Account } from "../../domain/types";
import { parseApiResponse, type ParsedXiaomiResponse } from "./parser";

export const XIAOMI_GLOBAL_BASE_URL = "https://sgp-api.buy.mi.com/bbs/api/global";
const PAYLOAD_RETRY_TRUE = '{"is_retry":true}';
const PAYLOAD_RETRY_FALSE = '{"is_retry":false}';

export function validateProxyUrl(proxyUrl: string | null | undefined): string | null {
  if (!proxyUrl) return null;
  const trimmed = proxyUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid proxyUrl format");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// proxy URLs are supported");
  }

  return trimmed;
}

export function normalizeServiceToken(token: string): string {
  const trimmed = token.trim();
  if (/%[0-9A-Fa-f]{2}/.test(trimmed)) {
    return trimmed;
  }
  return encodeURIComponent(trimmed);
}

export function formatXiaomiHeaders(serviceToken: string, deviceId: string): Record<string, string> {
  const normalizedToken = normalizeServiceToken(serviceToken);
  return {
    "User-Agent": "okhttp/4.12.0",
    "Accept-Encoding": "gzip, deflate, br",
    "Content-Type": "application/json; charset=utf-8",
    Connection: "keep-alive",
    Cookie: `new_bbs_serviceToken=${normalizedToken};versionCode=500411;versionName=5.4.11;deviceId=${deviceId};`,
  };
}

function combineSignals(timeoutMs: number, external?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!external) return timeoutSignal;
  return AbortSignal.any([timeoutSignal, external]);
}

export async function checkSwitchValue(options?: {
  timeoutMs?: number;
  proxy?: string | null;
  signal?: AbortSignal;
  baseUrl?: string;
}): Promise<{ httpStatus: number; rawBody: string }> {
  const baseUrl = options?.baseUrl ?? XIAOMI_GLOBAL_BASE_URL;
  const init: RequestInit & { proxy?: string } = {
    method: "GET",
    headers: {
      "User-Agent": "okhttp/4.12.0",
      "Accept-Encoding": "gzip, deflate, br",
      Connection: "keep-alive",
    },
    signal: combineSignals(options?.timeoutMs ?? 3000, options?.signal),
  };
  if (options?.proxy) init.proxy = options.proxy;

  const res = await fetch(`${baseUrl}/bl-switch/value`, init);
  const rawBody = await res.text();
  return { httpStatus: res.status, rawBody };
}

export async function checkUserState(
  account: Pick<Account, "serviceToken" | "proxyUrl">,
  options?: {
    timeoutMs?: number;
    deviceId?: string;
    signal?: AbortSignal;
    baseUrl?: string;
  }
): Promise<{ httpStatus: number; rawBody: string; parsed: ParsedXiaomiResponse }> {
  const baseUrl = options?.baseUrl ?? XIAOMI_GLOBAL_BASE_URL;
  const deviceId = options?.deviceId ?? "0".repeat(40);
  const init: RequestInit & { proxy?: string } = {
    method: "GET",
    headers: formatXiaomiHeaders(account.serviceToken, deviceId),
    signal: combineSignals(options?.timeoutMs ?? 4000, options?.signal),
  };
  if (account.proxyUrl) init.proxy = account.proxyUrl;

  const res = await fetch(`${baseUrl}/user/bl-switch/state`, init);
  const rawBody = await res.text();
  return {
    httpStatus: res.status,
    rawBody,
    parsed: parseApiResponse(rawBody),
  };
}

export async function applyBlAuth(
  account: Pick<Account, "serviceToken" | "proxyUrl">,
  options: {
    isRetry: boolean;
    deviceId: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    baseUrl?: string;
  }
): Promise<{ httpStatus: number; rawBody: string; parsed: ParsedXiaomiResponse }> {
  const baseUrl = options.baseUrl ?? XIAOMI_GLOBAL_BASE_URL;
  const init: RequestInit & { proxy?: string } = {
    method: "POST",
    headers: formatXiaomiHeaders(account.serviceToken, options.deviceId),
    body: options.isRetry ? PAYLOAD_RETRY_TRUE : PAYLOAD_RETRY_FALSE,
    signal: combineSignals(options.timeoutMs ?? 5000, options.signal),
  };
  if (account.proxyUrl) init.proxy = account.proxyUrl;

  const res = await fetch(`${baseUrl}/apply/bl-auth`, init);
  const rawBody = await res.text();
  return {
    httpStatus: res.status,
    rawBody,
    parsed: parseApiResponse(rawBody),
  };
}
