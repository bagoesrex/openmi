export type AccountStatus =
  | "READY"
  | "BLOCKED"
  | "TOO_NEW"
  | "APPROVED"
  | "EXPIRED"
  | "UNKNOWN";

export type TimingMode = "adaptive" | "legacy_asia" | "custom";

export type RunTriggerType = "SCHEDULED" | "DRY_RUN" | "MANUAL_APPLY";

export type RunVerdict =
  | "SUCCESS"
  | "QUOTA_EXHAUSTED"
  | "EXPIRED"
  | "BLOCKED"
  | "TOO_NEW"
  | "SKIPPED"
  | "NETWORK_ERROR"
  | "AMBIGUOUS";

export interface Account {
  id: string;
  label: string;
  cUserId: string | null;
  serviceToken: string;
  proxyUrl: string | null;
  sessionValid: number;
  accountStatus: AccountStatus;
  deadlineFormat: string | null;
  lastApplyResult: number | null;
  autoApplyEnabled: number;
  timingMode: TimingMode;
  customTimings: number[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAccountInput {
  label: string;
  cUserId?: string | null;
  serviceToken: string;
  proxyUrl?: string | null;
  autoApplyEnabled?: number;
  timingMode?: TimingMode;
  customTimings?: number[] | null;
}

export interface UpdateAccountPatch {
  label?: string;
  cUserId?: string | null;
  serviceToken?: string;
  proxyUrl?: string | null;
  sessionValid?: number;
  accountStatus?: AccountStatus;
  deadlineFormat?: string | null;
  lastApplyResult?: number | null;
  autoApplyEnabled?: number;
  timingMode?: TimingMode;
  customTimings?: number[] | null;
}

export interface ShotTelemetry {
  seq: number;
  deviceIdPrefix: string;
  scheduledAtMs: number;
  firedAtMs: number;
  jitterMs: number;
  completedAtMs: number;
  durationMs: number;
  estServerArrivalMs: number;
  httpStatus: number;
  apiCode: number | null;
  applyResult: number | null;
  outcome: string;
  rawBodySnippet: string;
}

export interface ExecutionRun {
  id: string;
  accountId: string | null;
  triggerType: RunTriggerType;
  targetMidnightMs: number;
  ntpOffsetMs: number | null;
  ntpSource: string | null;
  rttMedianMs: number | null;
  oneWayMs: number | null;
  timingMode: string | null;
  preCheckStatus: string | null;
  finalVerdict: RunVerdict;
  diagnosisHint: string | null;
  shots: ShotTelemetry[];
  startedAt: number;
  finishedAt: number;
}

export interface ExecutionLog {
  id: number;
  runId: string | null;
  accountId: string | null;
  timestamp: number;
  action: string;
  resultCode: number | null;
  message: string | null;
  rawPayload: string | null;
  errorDetails: string | null;
}

export type NewExecutionLog = {
  runId?: string | null;
  accountId?: string | null;
  timestamp: number;
  action: string;
  resultCode?: number | null;
  message?: string | null;
  rawPayload?: string | null;
  errorDetails?: string | null;
};
