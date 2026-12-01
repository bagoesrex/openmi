import { createHash, randomUUID } from "node:crypto";

export interface QrSession {
  sessionId: string;
  qrUrl: string;
  loginUrl: string;
  lpUrl: string;
  timeout: number;
  createdAt: number;
}

export type QrPollStatus = "WAITING" | "SCANNED" | "SUCCESS" | "EXPIRED" | "ERROR";

export interface QrPollResult {
  status: QrPollStatus;
  cUserId?: string;
  serviceToken?: string;
  error?: string;
}

export interface QrAuthEvent {
  action: "QR_AUTH_SUCCESS" | "QR_AUTH_ERROR";
  resultCode: number;
  message: string;
  rawPayload?: string | null;
  errorDetails?: string | null;
}

const XIAOMI_DOMAIN = /(^|\.)(xiaomi\.com|mi\.com)$/;
const CALLBACK_URL = "https://sgp-api.buy.mi.com/bbs/api/global/user/login-back";
const SID = "18n_bbs_global";
const SSO_LONGPOLLING_URL = `https://account.xiaomi.com/longPolling/loginUrl?sid=${SID}&_json=false&callback=${encodeURIComponent(
  CALLBACK_URL
)}`;
const SERVICELOGIN_URL = "https://account.xiaomi.com/pass/serviceLogin";
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function xiaomiUrl(input: string, base?: string): URL {
  const url = new URL(input, base);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !XIAOMI_DOMAIN.test(url.hostname)
  ) {
    throw new Error("Unexpected Xiaomi authentication destination");
  }
  return url;
}

export class SimpleCookieJar {
  private cookies = new Map<
    string,
    { cookie: Bun.Cookie; host: string; path: string; expires: number }
  >();

  public setCookies(headers: string[], source: string): void {
    const url = xiaomiUrl(source);
    for (const header of headers) {
      const cookie = Bun.Cookie.parse(header);
      if (!cookie?.name) continue;
      const host = cookie.domain?.toLowerCase().replace(/^\./, "") || url.hostname;
      if (
        host !== url.hostname &&
        !(url.hostname.endsWith(`.${host}`) && XIAOMI_DOMAIN.test(host))
      ) {
        continue;
      }
      const defaultPath = url.pathname.slice(0, url.pathname.lastIndexOf("/")) || "/";
      const path = /;\s*path=\//i.test(header) ? cookie.path || "/" : defaultPath;
      const key = JSON.stringify([host, path, cookie.name]);
      const expires =
        cookie.maxAge != null
          ? Date.now() + cookie.maxAge * 1000
          : cookie.expires?.getTime() ?? Infinity;
      if (!cookie.value || expires <= Date.now()) {
        this.cookies.delete(key);
      } else {
        this.cookies.set(key, { cookie, host, path, expires });
      }
    }
  }

  private matching(destination: string) {
    const url = xiaomiUrl(destination);
    return [...this.cookies.values()]
      .filter(
        ({ cookie, host, path, expires }) =>
          expires > Date.now() &&
          (url.hostname === host ||
            (Boolean(cookie.domain) && url.hostname.endsWith(`.${host}`))) &&
          (url.pathname === path ||
            url.pathname.startsWith(path.endsWith("/") ? path : `${path}/`))
      )
      .sort((a, b) => b.path.length - a.path.length);
  }

  public getCookieHeader(destination: string): string {
    return this.matching(destination)
      .map(({ cookie }) => `${cookie.name}=${cookie.value}`)
      .join("; ");
  }

  public get(name: string, destination: string): string | undefined {
    return this.matching(destination).find(({ cookie }) => cookie.name === name)?.cookie.value;
  }
}

function extractSetCookies(res: Response): string[] {
  if (typeof res.headers.getSetCookie === "function") {
    const list = res.headers.getSetCookie();
    if (list.length > 0) return list;
  }
  const single = res.headers.get("set-cookie");
  return single ? [single] : [];
}

interface InternalSession extends QrSession {
  status: QrPollStatus;
  cUserId?: string;
  serviceToken?: string;
  error?: string;
  abortController: AbortController;
  cookieJar: SimpleCookieJar;
}

export class QrAuthService {
  private sessions = new Map<string, InternalSession>();
  private fetchImpl: typeof fetch;
  private pollIntervalMs: number;
  private onEvent?: (event: QrAuthEvent) => void;

  constructor(options?: {
    fetchImpl?: typeof fetch;
    pollIntervalMs?: number;
    onEvent?: (event: QrAuthEvent) => void;
  }) {
    this.fetchImpl = options?.fetchImpl ?? globalThis.fetch;
    this.pollIntervalMs = options?.pollIntervalMs ?? 1000;
    this.onEvent = options?.onEvent;
    setInterval(() => this.cleanupOldSessions(), 60_000).unref();
  }

  public setEventHandler(handler: (event: QrAuthEvent) => void): void {
    this.onEvent = handler;
  }

  public calculateClientSign(nonce: string, ssecurity: string): string {
    const raw = `nonce=${nonce}&${ssecurity}`;
    const hash = createHash("sha1").update(raw).digest("base64");
    return encodeURIComponent(hash);
  }

  public async createSession(): Promise<QrSession> {
    const cookieJar = new SimpleCookieJar();
    const res = await this.fetchImpl(SSO_LONGPOLLING_URL, {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "application/json;charset=UTF-8",
      },
    });

    if (!res.ok) {
      throw new Error(`Failed to initialize Xiaomi QR session: HTTP ${res.status}`);
    }

    cookieJar.setCookies(extractSetCookies(res), SSO_LONGPOLLING_URL);

    const text = await res.text();
    const cleanText = text.startsWith("&&&START&&&") ? text.slice(11) : text;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(cleanText);
    } catch {
      throw new Error("Invalid QR session JSON received from Xiaomi");
    }

    if (typeof data?.qr !== "string" || typeof data?.lp !== "string") {
      throw new Error("Missing QR image or polling URL in Xiaomi response");
    }

    const sessionId = randomUUID();
    const timeoutRaw = typeof data.timeout === "number" ? data.timeout : 300;
    const session: InternalSession = {
      sessionId,
      qrUrl: xiaomiUrl(data.qr).href,
      loginUrl: typeof data.loginUrl === "string" ? data.loginUrl : "",
      lpUrl: xiaomiUrl(data.lp).href,
      timeout: Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.min(timeoutRaw, 600) : 300,
      createdAt: Date.now(),
      status: "WAITING",
      abortController: new AbortController(),
      cookieJar,
    };

    this.sessions.set(sessionId, session);
    const expiration = setTimeout(() => {
      if (session.status !== "SUCCESS" && session.status !== "ERROR") {
        session.status = "EXPIRED";
      }
      session.abortController.abort();
    }, session.timeout * 1000);
    expiration.unref?.();

    void this.startBackgroundPolling(session).finally(() => clearTimeout(expiration));

    return {
      sessionId: session.sessionId,
      qrUrl: session.qrUrl,
      loginUrl: session.loginUrl,
      lpUrl: session.lpUrl,
      timeout: session.timeout,
      createdAt: session.createdAt,
    };
  }

  public getSessionStatus(sessionId: string): QrPollResult | null {
    this.cleanupOldSessions();
    const session = this.sessions.get(sessionId);
    if (!session) return null;

    if (
      session.status !== "SUCCESS" &&
      session.status !== "ERROR" &&
      Date.now() - session.createdAt > session.timeout * 1000
    ) {
      session.status = "EXPIRED";
      session.abortController.abort();
    }

    return {
      status: session.status,
      cUserId: session.cUserId,
      serviceToken: session.serviceToken,
      error: session.error,
    };
  }

  public cancelSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.abortController.abort();
      this.sessions.delete(sessionId);
    }
  }

  private async startBackgroundPolling(session: InternalSession): Promise<void> {
    const startTime = Date.now();
    const maxDuration = session.timeout * 1000;

    try {
      while (!session.abortController.signal.aborted && Date.now() - startTime < maxDuration) {
        try {
          const cookieHeader = session.cookieJar.getCookieHeader(session.lpUrl);
          const res = await this.fetchImpl(session.lpUrl, {
            redirect: "error",
            headers: {
              "User-Agent": DEFAULT_UA,
              Accept: "application/json;charset=UTF-8",
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            },
            signal: session.abortController.signal,
          });

          if (!res.ok) {
            await Bun.sleep(this.pollIntervalMs);
            continue;
          }

          session.cookieJar.setCookies(extractSetCookies(res), session.lpUrl);
          const text = await res.text();
          const cleanText = text.startsWith("&&&START&&&") ? text.slice(11) : text;
          let data: Record<string, unknown>;
          try {
            data = JSON.parse(cleanText);
          } catch {
            session.status = "ERROR";
            session.error = "Invalid polling response from Xiaomi";
            return;
          }

          if (session.abortController.signal.aborted) return;
          const code = data?.code;
          if (code === 0) {
            session.status = "SCANNED";
            await this.finalizeAuth(session, data);
            return;
          } else if (code === 87001) {
            session.status = "SCANNED";
          } else if (code === 70016) {
            session.status = "WAITING";
          } else {
            session.status = "ERROR";
            session.error = "Xiaomi declined the QR polling request";
            return;
          }
          await Bun.sleep(this.pollIntervalMs);
        } catch {
          if (session.abortController.signal.aborted) return;
          await Bun.sleep(this.pollIntervalMs);
        }
      }

      if (!session.abortController.signal.aborted && session.status !== "SUCCESS") {
        session.status = "EXPIRED";
      }
    } catch (err) {
      if (!session.abortController.signal.aborted) {
        session.status = "ERROR";
        session.error = err instanceof Error ? err.message : "Unknown error during polling";
      }
    }
  }

  private async finalizeAuth(
    session: InternalSession,
    authData: Record<string, unknown>
  ): Promise<void> {
    try {
      let nonce = typeof authData.nonce === "string" ? authData.nonce : undefined;
      let ssecurity = typeof authData.ssecurity === "string" ? authData.ssecurity : undefined;
      let location = typeof authData.location === "string" ? authData.location : undefined;
      let userId = authData.userId != null ? String(authData.userId) : undefined;

      if (!location || !nonce || !ssecurity) {
        const serviceLoginUrl = `${SERVICELOGIN_URL}?sid=${SID}&_json=true`;
        const cookieHeader = session.cookieJar.getCookieHeader(serviceLoginUrl);
        const slRes = await this.fetchImpl(serviceLoginUrl, {
          signal: session.abortController.signal,
          redirect: "error",
          headers: {
            "User-Agent": DEFAULT_UA,
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
        });
        session.cookieJar.setCookies(extractSetCookies(slRes), serviceLoginUrl);
        const slText = await slRes.text();
        const cleanSlText = slText.startsWith("&&&START&&&") ? slText.slice(11) : slText;
        try {
          const slJson = JSON.parse(cleanSlText) as Record<string, unknown>;
          if (typeof slJson.nonce === "string") nonce = slJson.nonce;
          if (typeof slJson.ssecurity === "string") ssecurity = slJson.ssecurity;
          if (typeof slJson.location === "string") location = slJson.location;
          if (slJson.userId != null) userId = String(slJson.userId);
        } catch {
          // proceed to check required tokens
        }
      }

      if (!location || !nonce || !ssecurity) {
        const errMsg = "Missing security tokens from Xiaomi response";
        session.status = "ERROR";
        session.error = errMsg;
        this.onEvent?.({
          action: "QR_AUTH_ERROR",
          resultCode: 500,
          message: errMsg,
          errorDetails: errMsg,
        });
        return;
      }

      const clientSign = this.calculateClientSign(nonce, ssecurity);
      let currentUrl = xiaomiUrl(
        `${location}${location.includes("?") ? "&" : "?"}clientSign=${clientSign}`
      ).href;

      const maxRedirects = 10;
      let redirectsCount = 0;
      let lastStatus = 0;
      let extractedToken: string | undefined;
      let extractedUserId: string | undefined = userId;

      while (redirectsCount < maxRedirects) {
        redirectsCount += 1;
        const cookieHeader = session.cookieJar.getCookieHeader(currentUrl);
        const res = await this.fetchImpl(currentUrl, {
          headers: {
            "User-Agent": DEFAULT_UA,
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          redirect: "manual",
          signal: session.abortController.signal,
        });

        lastStatus = res.status;
        const setCookies = extractSetCookies(res);
        if (setCookies.length > 0) {
          session.cookieJar.setCookies(setCookies, currentUrl);
        }

        extractedToken =
          session.cookieJar.get("new_bbs_serviceToken", currentUrl) ||
          session.cookieJar.get("serviceToken", currentUrl) ||
          session.cookieJar.get("bbs_serviceToken", currentUrl) ||
          extractedToken;

        extractedUserId =
          session.cookieJar.get("cUserId", currentUrl) ||
          session.cookieJar.get("userId", currentUrl) ||
          extractedUserId;

        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get("location");
          if (!loc) break;
          const next = xiaomiUrl(loc, currentUrl);
          extractedToken ||=
            next.searchParams.get("new_bbs_serviceToken") ||
            next.searchParams.get("serviceToken") ||
            next.searchParams.get("token") ||
            undefined;
          extractedUserId ||=
            next.searchParams.get("cUserId") || next.searchParams.get("userId") || undefined;
          currentUrl = next.href;
          continue;
        }

        const lastBody = await res.text().catch(() => "");
        try {
          const bodyJson = JSON.parse(
            lastBody.startsWith("&&&START&&&") ? lastBody.slice(11) : lastBody
          ) as Record<string, any>;
          const bToken =
            bodyJson.data?.new_bbs_serviceToken ||
            bodyJson.data?.serviceToken ||
            bodyJson.new_bbs_serviceToken ||
            bodyJson.serviceToken;
          if (typeof bToken === "string" && bToken && !extractedToken) {
            extractedToken = bToken;
          }
          const bUser = bodyJson.data?.cUserId || bodyJson.data?.userId || bodyJson.userId;
          if (bUser != null && !extractedUserId) {
            extractedUserId = String(bUser);
          }
        } catch {
          // ignore non-JSON final response body
        }
        break;
      }

      if (session.abortController.signal.aborted) return;
      if (!extractedToken || lastStatus < 200 || lastStatus >= 300) {
        const errDetails = `Incomplete QR authorization (hops: ${redirectsCount}, status: ${lastStatus})`;
        session.status = "ERROR";
        session.error = errDetails;
        this.onEvent?.({
          action: "QR_AUTH_ERROR",
          resultCode: lastStatus || 500,
          message: errDetails,
          rawPayload: JSON.stringify({ hops: redirectsCount, httpStatus: lastStatus }),
          errorDetails: errDetails,
        });
        return;
      }

      session.serviceToken = extractedToken;
      session.cUserId = extractedUserId;
      session.status = "SUCCESS";
      this.onEvent?.({
        action: "QR_AUTH_SUCCESS",
        resultCode: 0,
        message: `Xiaomi QR login authorized successfully${extractedUserId ? ` for ID ${extractedUserId}` : ""}`,
      });
    } catch (err) {
      if (session.abortController.signal.aborted) return;
      const errMsg =
        err instanceof Error ? err.message : "Failed to exchange Xiaomi QR authorization";
      session.status = "ERROR";
      session.error = errMsg;
      this.onEvent?.({
        action: "QR_AUTH_ERROR",
        resultCode: 500,
        message: errMsg,
        errorDetails: errMsg,
      });
    }
  }

  private cleanupOldSessions(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions.entries()) {
      if (now - session.createdAt > 600_000) {
        session.abortController.abort();
        this.sessions.delete(id);
      }
    }
  }
}

export const qrAuthService = new QrAuthService();
