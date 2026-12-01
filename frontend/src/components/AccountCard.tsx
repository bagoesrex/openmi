import { useState } from "react";
import {
  CheckCircle2,
  Edit3,
  Flame,
  Play,
  ShieldAlert,
  Trash2,
  Zap,
} from "lucide-react";
import type { AccountStatus, PublicAccount } from "../lib/types";

interface AccountCardProps {
  account: PublicAccount;
  oneWayMs: number;
  busyAction: string | null;
  onTest: (id: string) => void;
  onDryRun: (id: string) => void;
  onApplyNow: (id: string) => void;
  onToggleAuto: (acc: PublicAccount) => void;
  onEdit: (acc: PublicAccount) => void;
  onDelete: (id: string) => void;
}

const STATUS_STYLE: Record<AccountStatus, string> = {
  READY: "bg-emerald-50 text-emerald-700 border-emerald-200",
  APPROVED: "bg-sky-50 text-sky-700 border-sky-200",
  BLOCKED: "bg-amber-50 text-amber-700 border-amber-200",
  TOO_NEW: "bg-purple-50 text-purple-700 border-purple-200",
  EXPIRED: "bg-red-50 text-red-700 border-red-200",
  UNKNOWN: "bg-slate-100 text-slate-600 border-slate-200",
};

export function AccountCard({
  account,
  oneWayMs,
  busyAction,
  onTest,
  onDryRun,
  onApplyNow,
  onToggleAuto,
  onEdit,
  onDelete,
}: AccountCardProps) {
  const [confirmApply, setConfirmApply] = useState(false);

  const timingSummary =
    account.timingMode === "adaptive"
      ? `Adaptive (+${oneWayMs}ms est. arrival)`
      : account.timingMode === "legacy_asia"
        ? "Legacy Asia (58.8–59.9s)"
        : `Custom (${account.customTimings?.join(", ") || "default"})`;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm font-semibold text-slate-900 truncate">{account.label}</h3>
            <span
              className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
                STATUS_STYLE[account.accountStatus]
              }`}
            >
              {account.accountStatus}
            </span>
            {account.sessionValid === 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-red-600">
                <ShieldAlert className="w-3 h-3" /> Re-auth needed
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-1 font-mono truncate">
            ID: {account.cUserId ?? "manual"} · Token: {account.serviceTokenMasked}
          </p>
        </div>

        <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer shrink-0">
          <input
            type="checkbox"
            checked={account.autoApplyEnabled === 1}
            onChange={() => onToggleAuto(account)}
            className="rounded border-slate-300 text-orange-600 focus:ring-orange-500"
          />
          <span>Auto 23:00</span>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 bg-slate-50 rounded-lg px-3 py-2 border border-slate-100">
        <span>
          Timing: <strong className="text-slate-800">{timingSummary}</strong>
        </span>
        {account.proxyUrl && (
          <span className="font-mono text-slate-500 truncate max-w-[220px]">
            Proxy: {account.proxyUrl}
          </span>
        )}
        {account.deadlineFormat && (
          <span className="text-amber-700 font-medium">
            Deadline: {account.deadlineFormat}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => onTest(account.id)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 disabled:opacity-50 cursor-pointer"
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            {busyAction === "test" ? "Checking..." : "Test Status"}
          </button>

          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => onDryRun(account.id)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 disabled:opacity-50 cursor-pointer"
          >
            <Zap className="w-3.5 h-3.5 text-orange-500" />
            {busyAction === "dry-run" ? "Running..." : "Dry-Run Burst"}
          </button>

          {!confirmApply ? (
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => setConfirmApply(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-orange-200 bg-orange-50/70 hover:bg-orange-100 text-orange-700 disabled:opacity-50 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              Apply Now
            </button>
          ) : (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => {
                  setConfirmApply(false);
                  onApplyNow(account.id);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-orange-600 hover:bg-orange-700 text-white cursor-pointer"
              >
                <Flame className="w-3.5 h-3.5" />
                {busyAction === "apply" ? "Sending..." : "Confirm Live Fire"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmApply(false)}
                className="px-2 py-1.5 text-xs text-slate-500 hover:text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onEdit(account)}
            title="Edit or refresh via QR"
            className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 cursor-pointer"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onDelete(account.id)}
            title="Delete account"
            className="p-1.5 rounded-lg border border-slate-200 hover:bg-red-50 hover:border-red-200 text-slate-500 hover:text-red-600 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
