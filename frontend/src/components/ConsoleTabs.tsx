import { useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileBarChart2,
  Terminal,
  Trash2,
} from "lucide-react";
import { api } from "../lib/api";
import type { ExecutionLog, ExecutionRun, PublicAccount, RunVerdict } from "../lib/types";

interface ConsoleTabsProps {
  token: string;
  accounts: PublicAccount[];
  logs: ExecutionLog[];
  runs: ExecutionRun[];
  onClearLogs: () => void;
  onClearRuns: () => void;
}

const VERDICT_BADGE: Record<RunVerdict, string> = {
  SUCCESS: "bg-emerald-50 text-emerald-700 border-emerald-200",
  QUOTA_EXHAUSTED: "bg-amber-50 text-amber-700 border-amber-200",
  EXPIRED: "bg-red-50 text-red-700 border-red-200",
  BLOCKED: "bg-red-50 text-red-700 border-red-200",
  TOO_NEW: "bg-purple-50 text-purple-700 border-purple-200",
  SKIPPED: "bg-slate-100 text-slate-600 border-slate-200",
  NETWORK_ERROR: "bg-rose-50 text-rose-700 border-rose-200",
  AMBIGUOUS: "bg-slate-100 text-slate-700 border-slate-300",
};

function fmtTime(ms: number): string {
  return new Date(ms).toISOString().slice(11, 23);
}

export function ConsoleTabs({
  token,
  accounts,
  logs,
  runs,
  onClearLogs,
  onClearRuns,
}: ConsoleTabsProps) {
  const [tab, setTab] = useState<"logs" | "runs">("runs");
  const [accountFilter, setAccountFilter] = useState<string>("all");
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [copiedRunId, setCopiedRunId] = useState<string | null>(null);

  const accountMap = new Map(accounts.map((a) => [a.id, a.label]));
  const filteredLogs =
    accountFilter === "all"
      ? logs
      : logs.filter((l) => l.accountId === accountFilter);

  const handleCopyReport = async (runId: string) => {
    try {
      const { markdown } = await api.getRunReport(token, runId);
      await navigator.clipboard.writeText(markdown);
      setCopiedRunId(runId);
      setTimeout(() => setCopiedRunId((prev) => (prev === runId ? null : prev)), 2000);
    } catch {
      // clipboard fallback ignored
    }
  };

  return (
    <section className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
      <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab("runs")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
              tab === "runs"
                ? "bg-white text-slate-900 border border-slate-200 shadow-2xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <FileBarChart2 className="w-3.5 h-3.5 text-orange-600" />
            Run Diagnostics ({runs.length})
          </button>

          <button
            type="button"
            onClick={() => setTab("logs")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
              tab === "logs"
                ? "bg-white text-slate-900 border border-slate-200 shadow-2xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Terminal className="w-3.5 h-3.5 text-slate-600" />
            Live Log Stream ({filteredLogs.length})
          </button>
        </div>

        <div className="flex items-center gap-2">
          {tab === "logs" && (
            <select
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
              className="text-xs border border-slate-300 rounded-lg px-2 py-1 bg-white"
            >
              <option value="all">All Accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={tab === "logs" ? onClearLogs : onClearRuns}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-200 hover:bg-red-50 hover:border-red-200 text-slate-600 hover:text-red-700 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear
          </button>
        </div>
      </div>

      {tab === "logs" ? (
        <div className="max-h-96 overflow-y-auto terminal-scroll p-3 space-y-1.5 font-mono text-xs bg-slate-50/50">
          {filteredLogs.length === 0 ? (
            <div className="py-10 text-center text-slate-400">
              No execution logs yet. Run Test Status or Dry-Run Burst to stream telemetry.
            </div>
          ) : (
            filteredLogs.map((log) => (
              <div
                key={log.id}
                className="flex items-start gap-2 px-2.5 py-1.5 rounded bg-white border border-slate-100"
              >
                <span className="text-slate-400 shrink-0">{fmtTime(log.timestamp)}</span>
                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold shrink-0">
                  {log.action}
                </span>
                <span className="text-slate-800 break-all">{log.message}</span>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="max-h-[480px] overflow-y-auto terminal-scroll divide-y divide-slate-100">
          {runs.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              No execution runs recorded yet. Use Dry-Run Burst or wait for the 23:00 WIB cycle.
            </div>
          ) : (
            runs.map((run) => {
              const isOpen = expandedRunId === run.id;
              const accLabel = run.accountId ? accountMap.get(run.accountId) ?? run.accountId : "System";
              return (
                <div key={run.id} className="p-4 hover:bg-slate-50/60">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setExpandedRunId(isOpen ? null : run.id)}
                      className="flex items-center gap-2 text-left cursor-pointer"
                    >
                      {isOpen ? (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      )}
                      <span className="text-sm font-semibold text-slate-900">{accLabel}</span>
                      <span className="text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">
                        {run.triggerType}
                      </span>
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
                          VERDICT_BADGE[run.finalVerdict]
                        }`}
                      >
                        {run.finalVerdict}
                      </span>
                      <span className="text-xs text-slate-400 font-mono">
                        {new Date(run.finishedAt).toLocaleString()}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleCopyReport(run.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
                    >
                      {copiedRunId === run.id ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          Copied Markdown
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Copy Debug Report
                        </>
                      )}
                    </button>
                  </div>

                  {run.diagnosisHint && (
                    <p className="mt-1.5 pl-6 text-xs text-slate-600">{run.diagnosisHint}</p>
                  )}

                  {isOpen && (
                    <div className="mt-3 pl-6 overflow-x-auto">
                      <div className="text-[11px] text-slate-500 mb-2 font-mono">
                        NTP: {run.ntpOffsetMs ?? 0}ms ({run.ntpSource ?? "n/a"}) · RTT:{" "}
                        {run.rttMedianMs ?? "?"}ms · 1-way: {run.oneWayMs ?? "?"}ms · Mode:{" "}
                        {run.timingMode ?? "n/a"}
                      </div>
                      <table className="w-full text-xs border border-slate-200 rounded-lg overflow-hidden">
                        <thead className="bg-slate-50 text-slate-600">
                          <tr>
                            <th className="px-2.5 py-1.5 text-left">#</th>
                            <th className="px-2.5 py-1.5 text-left">Scheduled &rarr; Fired</th>
                            <th className="px-2.5 py-1.5 text-right">Jitter</th>
                            <th className="px-2.5 py-1.5 text-right">RTT</th>
                            <th className="px-2.5 py-1.5 text-right">Est. Arrival vs T0</th>
                            <th className="px-2.5 py-1.5 text-left">HTTP / Code / Apply</th>
                            <th className="px-2.5 py-1.5 text-left">Outcome</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono">
                          {run.shots.map((s) => {
                            const delta = s.estServerArrivalMs - run.targetMidnightMs;
                            return (
                              <tr key={s.seq} className="bg-white">
                                <td className="px-2.5 py-1.5">{s.seq}</td>
                                <td className="px-2.5 py-1.5">
                                  {fmtTime(s.scheduledAtMs)} &rarr; {fmtTime(s.firedAtMs)}
                                </td>
                                <td className="px-2.5 py-1.5 text-right">{s.jitterMs}ms</td>
                                <td className="px-2.5 py-1.5 text-right">{s.durationMs}ms</td>
                                <td className="px-2.5 py-1.5 text-right">
                                  {delta >= 0 ? `+${delta}` : delta}ms
                                </td>
                                <td className="px-2.5 py-1.5">
                                  {s.httpStatus} / {s.apiCode ?? "-"} / {s.applyResult ?? "-"}
                                </td>
                                <td className="px-2.5 py-1.5">{s.outcome}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
