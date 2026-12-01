export interface ParsedXiaomiResponse {
  raw: string;
  code: number | null;
  message: string;
  applyResult: number | null;
  isPass: number | null;
  buttonState: number | null;
  deadlineFormat: string | null;
  isStatusUnavailable: boolean;
}

function toIntOrNull(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return Math.trunc(val);
  if (typeof val === "string" && /^-?\d+$/.test(val.trim())) return parseInt(val.trim(), 10);
  return null;
}

function matchInt(text: string, key: string): number | null {
  const re = new RegExp(`["']?${key}["']?\\s*[:=]\\s*(-?\\d+)`, "i");
  const m = text.match(re);
  return m ? parseInt(m[1], 10) : null;
}

function matchStr(text: string, key: string): string | null {
  const re = new RegExp(`["']?${key}["']?\\s*[:=]\\s*["']([^"']*)["']`, "i");
  const m = text.match(re);
  return m ? m[1] : null;
}

export function parseApiResponse(rawBody: string): ParsedXiaomiResponse {
  const cleaned = rawBody.replace(/^\uFEFF/, "").trim();
  const base: ParsedXiaomiResponse = {
    raw: rawBody,
    code: null,
    message: "",
    applyResult: null,
    isPass: null,
    buttonState: null,
    deadlineFormat: null,
    isStatusUnavailable: false,
  };

  if (!cleaned) {
    return { ...base, isStatusUnavailable: true };
  }

  if (/^-?\d+$/.test(cleaned)) {
    return { ...base, code: parseInt(cleaned, 10) };
  }

  try {
    let parsed: unknown = JSON.parse(cleaned);
    if (typeof parsed === "string") {
      parsed = JSON.parse(parsed);
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const data =
        obj.data && typeof obj.data === "object" && !Array.isArray(obj.data)
          ? (obj.data as Record<string, unknown>)
          : null;

      const code = toIntOrNull(obj.code);
      const message =
        typeof obj.msg === "string"
          ? obj.msg
          : typeof obj.message === "string"
            ? obj.message
            : "";
      const applyResult = data ? toIntOrNull(data.apply_result) : toIntOrNull(obj.apply_result);
      const isPass = data ? toIntOrNull(data.is_pass) : toIntOrNull(obj.is_pass);
      const buttonState = data ? toIntOrNull(data.button_state) : toIntOrNull(obj.button_state);
      const deadlineRaw = data?.deadline_format ?? obj.deadline_format;
      const deadlineFormat =
        typeof deadlineRaw === "string" && deadlineRaw.trim() !== ""
          ? deadlineRaw.trim()
          : null;

      const hasAnyField =
        code !== null || applyResult !== null || isPass !== null || buttonState !== null;

      return {
        raw: rawBody,
        code,
        message,
        applyResult,
        isPass,
        buttonState,
        deadlineFormat,
        isStatusUnavailable: !hasAnyField,
      };
    }
  } catch {
    // Fall through to defensive regex extraction
  }

  const code = matchInt(cleaned, "code");
  const applyResult = matchInt(cleaned, "apply_result");
  const isPass = matchInt(cleaned, "is_pass");
  const buttonState = matchInt(cleaned, "button_state");
  const deadlineFormat = matchStr(cleaned, "deadline_format");
  const message = matchStr(cleaned, "msg") ?? matchStr(cleaned, "message") ?? "";

  const hasAnyField =
    code !== null || applyResult !== null || isPass !== null || buttonState !== null;

  return {
    raw: rawBody,
    code,
    message,
    applyResult,
    isPass,
    buttonState,
    deadlineFormat: deadlineFormat && deadlineFormat.trim() !== "" ? deadlineFormat : null,
    isStatusUnavailable: !hasAnyField,
  };
}
