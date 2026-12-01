import { useEffect, useState } from "react";
import { Activity, LogOut, RefreshCw, Wifi, WifiOff } from "lucide-react";
import type { SseStatus } from "../hooks/useSSE";
import type { SystemTelemetry } from "../lib/types";

interface TopBarProps {
  telemetry: SystemTelemetry | null;
  sseStatus: SseStatus;
  probing: boolean;
  onProbe: () => void;
  onLogout: () => void;
}

function formatInOffset(utcMs: number, offsetHours: number): string {
  const d = new Date(utcMs + offsetHours * 3600_000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function formatCountdown(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const h = String(Math.floor(clamped / 3600)).padStart(2, "0");
  const m = String(Math.floor((clamped % 3600) / 60)).padStart(2, "0");
  const s = String(clamped % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

export function TopBar({
  telemetry,
  sseStatus,
  probing,
  onProbe,
  onLogout,
}: TopBarProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  const calibratedNow = nowMs + (telemetry?.ntpOffsetMs ?? 0);
  const beijingTime = formatInOffset(calibratedNow, 8);
  const wibTime = formatInOffset(calibratedNow, 7);

  const nextTarget = telemetry?.nextTargetMs ?? 0;
  const countdown = nextTarget > 0 ? formatCountdown(nextTarget - calibratedNow) : "--:--:--";

  return (
    <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <img src="/favicon.svg" alt="OpenMi" className="w-8 h-8 rounded-lg" />
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-semibold text-slate-900">OpenMi v2</h1>
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-orange-50 text-orange-700 border border-orange-200">
                Global sgp-api
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Beijing <span className="font-mono font-medium text-slate-700">{beijingTime}</span> · WIB{" "}
              <span className="font-mono font-medium text-slate-700">{wibTime}</span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
            <span className="text-slate-500">Next 23:00 WIB:</span>
            <span className="font-mono font-semibold text-orange-600">{countdown}</span>
          </div>

          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
            <Activity className="w-3.5 h-3.5 text-slate-500" />
            <span>
              NTP{" "}
              <strong className="font-mono text-slate-800">
                {telemetry ? `${telemetry.ntpOffsetMs >= 0 ? "+" : ""}${telemetry.ntpOffsetMs}ms` : "--"}
              </strong>
            </span>
            <span className="text-slate-300">|</span>
            <span>
              RTT{" "}
              <strong className="font-mono text-slate-800">
                {telemetry ? `${telemetry.warmRttMedianMs}ms` : "--"}
              </strong>
              {telemetry && (
                <span className="text-slate-500"> (1-way ~{telemetry.oneWayMs}ms)</span>
              )}
            </span>
            <button
              type="button"
              onClick={onProbe}
              disabled={probing}
              title="Run SNTP sync & sgp-api RTT probe"
              className="ml-1 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-medium disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${probing ? "animate-spin" : ""}`} />
              Re-Probe
            </button>
          </div>

          <div
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border ${
              sseStatus === "connected"
                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                : sseStatus === "connecting"
                  ? "bg-amber-50 text-amber-700 border-amber-200"
                  : "bg-red-50 text-red-700 border-red-200"
            }`}
          >
            {sseStatus === "connected" ? (
              <Wifi className="w-3.5 h-3.5" />
            ) : (
              <WifiOff className="w-3.5 h-3.5" />
            )}
            <span>SSE {sseStatus}</span>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-xs font-medium text-slate-700 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Logout
          </button>
        </div>
      </div>
    </header>
  );
}
