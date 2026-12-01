import type { ExecutionRun, RunVerdict, ShotTelemetry } from "../domain/types";

export function redactToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length <= 8) return "***";
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function redactSecretText(text: string, tokens: string[] = []): string {
  let out = text;
  for (const tok of tokens) {
    if (!tok) continue;
    const masked = redactToken(tok);
    out = out.split(tok).join(masked);
    const enc = encodeURIComponent(tok.trim());
    if (enc && enc !== tok) {
      out = out.split(enc).join(masked);
    }
  }
  out = out.replace(/(new_bbs_serviceToken|serviceToken)=([^;\s&"']+)/gi, (_, k, v) => {
    return `${k}=${redactToken(v)}`;
  });
  return out;
}

export function buildDiagnosisHint(
  verdict: RunVerdict,
  shots: ShotTelemetry[],
  targetMidnightMs: number
): string {
  if (shots.length === 0) {
    return `Run finished with verdict ${verdict} and 0 shots fired.`;
  }

  const arrivalDeltas = shots.map((s) => s.estServerArrivalMs - targetMidnightMs);
  const minDelta = Math.min(...arrivalDeltas);
  const maxDelta = Math.max(...arrivalDeltas);
  const avgJitter = Math.round(
    shots.reduce((acc, s) => acc + Math.abs(s.jitterMs), 0) / shots.length
  );

  if (verdict === "SUCCESS") {
    const winningShot = shots.find((s) => s.outcome === "SUCCESS" || s.outcome === "PROVISIONAL_100003");
    const delta = winningShot ? winningShot.estServerArrivalMs - targetMidnightMs : minDelta;
    return `Unlock granted on shot #${winningShot?.seq ?? "?"} (est. server arrival ${delta >= 0 ? "+" : ""}${delta}ms vs 00:00:00.000 GMT+8, avg jitter ${avgJitter}ms).`;
  }

  if (verdict === "QUOTA_EXHAUSTED") {
    if (maxDelta < 0) {
      const shift = Math.abs(maxDelta) + 15;
      return `All ${shots.length} shots arrived early (${minDelta}ms..${maxDelta}ms before 00:00:00.000 GMT+8, apply_result=3); shift +${shift}ms or check NTP offset.`;
    }
    if (minDelta > 150) {
      return `Shots arrived late (+${minDelta}ms..+${maxDelta}ms after 00:00:00.000 GMT+8, apply_result=3); quota likely claimed before arrival.`;
    }
    return `Shots spanned ${minDelta >= 0 ? "+" : ""}${minDelta}ms..+${maxDelta}ms around 00:00:00.000 GMT+8 (apply_result=3, avg jitter ${avgJitter}ms); quota depleted.`;
  }

  return `Verdict ${verdict} across ${shots.length} shot(s) (arrival span ${minDelta}ms..${maxDelta}ms, avg jitter ${avgJitter}ms).`;
}

function fmtIsoMs(ms: number): string {
  return new Date(ms).toISOString();
}

export function formatRunReportMarkdown(
  run: ExecutionRun,
  accountLabel?: string,
  extraSecrets: string[] = []
): string {
  const lines: string[] = [
    `# OpenMi v2 Run Diagnostic Report`,
    ``,
    `- **Run ID:** \`${run.id}\``,
    `- **Account:** ${accountLabel ? `${accountLabel} (\`${run.accountId ?? "system"}\`)` : `\`${run.accountId ?? "system"}\``}`,
    `- **Trigger:** \`${run.triggerType}\``,
    `- **Verdict:** \`${run.finalVerdict}\``,
    `- **Target Midnight (GMT+8 / UTC):** \`${fmtIsoMs(run.targetMidnightMs)}\` (\`${run.targetMidnightMs}\`)`,
    `- **Timing Mode:** \`${run.timingMode ?? "unknown"}\``,
    `- **Pre-Check Status:** \`${run.preCheckStatus ?? "unknown"}\``,
    `- **NTP Offset / Source:** \`${run.ntpOffsetMs ?? 0}ms\` (\`${run.ntpSource ?? "unknown"}\`)`,
    `- **Latency (Median RTT / One-Way):** \`${run.rttMedianMs ?? "?"}ms\` / \`${run.oneWayMs ?? "?"}ms\``,
    `- **Diagnosis:** ${redactSecretText(run.diagnosisHint ?? "None", extraSecrets)}`,
    ``,
    `## Shot Timeline (${run.shots.length} shot${run.shots.length === 1 ? "" : "s"})`,
    ``,
    `| # | DeviceId | Fired (ISO) | Jitter | RTT | Est. Arrival vs T0 | HTTP | Code / Apply | Outcome | Snippet |`,
    `|---:|---|---|---:|---:|---:|---:|---|---|---|`,
  ];

  for (const s of run.shots) {
    const delta = s.estServerArrivalMs - run.targetMidnightMs;
    const deltaStr = `${delta >= 0 ? "+" : ""}${delta}ms`;
    const snippet = redactSecretText(s.rawBodySnippet || "", extraSecrets)
      .replace(/\|/g, "\\|")
      .replace(/\r?\n/g, " ")
      .slice(0, 100);
    lines.push(
      `| ${s.seq} | \`${s.deviceIdPrefix}\` | \`${fmtIsoMs(s.firedAtMs)}\` | ${s.jitterMs}ms | ${s.durationMs}ms | ${deltaStr} | ${s.httpStatus} | ${s.apiCode ?? "-"} / ${s.applyResult ?? "-"} | \`${s.outcome}\` | \`${snippet}\` |`
    );
  }

  return redactSecretText(lines.join("\n"), extraSecrets);
}
