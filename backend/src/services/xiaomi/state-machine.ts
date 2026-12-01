import type { AccountStatus } from "../../domain/types";
import type { ParsedXiaomiResponse } from "./parser";

export interface AccountStatusEvaluation {
  status: AccountStatus;
  deadlineFormat: string | null;
  sessionValid: boolean;
  message: string;
}

export type BurstAction =
  | "SUCCESS"
  | "PROVISIONAL_100003"
  | "QUOTA_EXHAUSTED"
  | "EXPIRED"
  | "BLOCKED"
  | "TRANSIENT"
  | "RATE_LIMITED"
  | "AMBIGUOUS";

export interface BurstShotEvaluation {
  action: BurstAction;
  shouldAbortWave: boolean;
  needsStatusResolve: boolean;
  applyResult: number | null;
  apiCode: number | null;
  message: string;
}

export function evaluateAccountStatus(parsed: ParsedXiaomiResponse): AccountStatusEvaluation {
  if (parsed.code === 100004 || parsed.code === 10004) {
    return {
      status: "EXPIRED",
      deadlineFormat: null,
      sessionValid: false,
      message: parsed.message || "Session expired or invalid token",
    };
  }

  if (parsed.isPass === 1) {
    return {
      status: "APPROVED",
      deadlineFormat: parsed.deadlineFormat,
      sessionValid: true,
      message: "Account already approved for unlock",
    };
  }

  if (parsed.isPass === 4 && parsed.buttonState === 1) {
    return {
      status: "READY",
      deadlineFormat: parsed.deadlineFormat,
      sessionValid: true,
      message: "Eligible and ready for quota burst",
    };
  }

  if (parsed.isPass === 4 && parsed.buttonState === 2) {
    return {
      status: "BLOCKED",
      deadlineFormat: parsed.deadlineFormat,
      sessionValid: true,
      message: parsed.deadlineFormat
        ? `Account blocked/cooldown until ${parsed.deadlineFormat}`
        : "Account in cooldown or blocked",
    };
  }

  if (parsed.isPass === 4 && parsed.buttonState === 3) {
    return {
      status: "TOO_NEW",
      deadlineFormat: parsed.deadlineFormat,
      sessionValid: true,
      message: "Account age under 30 days (TOO_NEW)",
    };
  }

  return {
    status: "UNKNOWN",
    deadlineFormat: parsed.deadlineFormat,
    sessionValid: true,
    message: parsed.message || "Unrecognized or unavailable account state",
  };
}

export function evaluateBurstShot(parsed: ParsedXiaomiResponse): BurstShotEvaluation {
  const apiCode = parsed.code;
  const applyResult = parsed.applyResult;

  if (apiCode === 100004 || apiCode === 10004) {
    return {
      action: "EXPIRED",
      shouldAbortWave: true,
      needsStatusResolve: false,
      applyResult,
      apiCode,
      message: parsed.message || "Session expired (100004)",
    };
  }

  if (apiCode === 100003) {
    return {
      action: "PROVISIONAL_100003",
      shouldAbortWave: false,
      needsStatusResolve: true,
      applyResult,
      apiCode,
      message: parsed.message || "Code 100003 requires resolveStatus() verification",
    };
  }

  if (apiCode === 100001 || applyResult === 2 || applyResult === 4) {
    return {
      action: "BLOCKED",
      shouldAbortWave: true,
      needsStatusResolve: false,
      applyResult,
      apiCode,
      message: parsed.message || `Account limit or cooldown (code=${apiCode}, apply_result=${applyResult})`,
    };
  }

  if (apiCode === 0 && applyResult === 1) {
    return {
      action: "SUCCESS",
      shouldAbortWave: true,
      needsStatusResolve: false,
      applyResult,
      apiCode,
      message: "Unlock quota granted (apply_result=1)",
    };
  }

  if (applyResult === 3) {
    // Never abort burst wave on apply_result=3: earlier shots hit yesterday's exhausted pool.
    return {
      action: "QUOTA_EXHAUSTED",
      shouldAbortWave: false,
      needsStatusResolve: false,
      applyResult,
      apiCode,
      message: "Daily quota exhausted on this shot (continuing wave)",
    };
  }

  if (applyResult === 6) {
    return {
      action: "RATE_LIMITED",
      shouldAbortWave: true,
      needsStatusResolve: false,
      applyResult,
      apiCode,
      message: "Rate limited by Xiaomi (apply_result=6)",
    };
  }

  if (applyResult === 5 || applyResult === 7) {
    return {
      action: "TRANSIENT",
      shouldAbortWave: false,
      needsStatusResolve: false,
      applyResult,
      apiCode,
      message: `Transient server status (apply_result=${applyResult})`,
    };
  }

  return {
    action: "AMBIGUOUS",
    shouldAbortWave: false,
    needsStatusResolve: true,
    applyResult,
    apiCode,
    message: parsed.isStatusUnavailable
      ? "Empty or unparseable Xiaomi response"
      : parsed.message || `Ambiguous response (code=${apiCode}, apply_result=${applyResult})`,
  };
}
