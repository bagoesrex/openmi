import { createHash } from "node:crypto";
import type { TimingMode } from "../../domain/types";

export const LEGACY_ASIA_TIMINGS = [58.8, 59.1, 59.3, 59.5, 59.7, 59.9];
export const ADAPTIVE_SPREAD_OFFSETS = [-0.06, -0.015, 0.015, 0.055, 0.12];

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function generateDeviceId(): string {
  const seed = `${crypto.randomUUID()}-${Date.now()}-${Math.random()}`;
  return createHash("sha1").update(seed).digest("hex").toUpperCase();
}

export function resolveBurstOffsets(
  mode: TimingMode,
  oneWayMs: number,
  customTimings?: number[] | null
): number[] {
  if (mode === "legacy_asia") {
    return [...LEGACY_ASIA_TIMINGS];
  }

  if (mode === "custom" && Array.isArray(customTimings)) {
    const valid = customTimings
      .filter((n) => typeof n === "number" && Number.isFinite(n) && n >= 55 && n <= 61)
      .map(round3)
      .sort((a, b) => a - b)
      .slice(0, 10);
    if (valid.length > 0) return valid;
  }

  const safeOneWayMs = Number.isFinite(oneWayMs) ? Math.max(0, oneWayMs) : 5;
  const anchorSec = 60 - safeOneWayMs / 1000;
  return ADAPTIVE_SPREAD_OFFSETS.map((delta) => round3(clamp(anchorSec + delta, 55, 60.8)));
}
