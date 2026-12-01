import { createHash, randomUUID } from "crypto";
import { logBroadcaster } from "../broadcaster";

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

const XIAOMI_DOMAIN = /(^|\.)(xiaomi\.com|mi\.com)$/;

function xiaomiUrl(input: string, base?: string): URL {
  const url = new URL(input, base);
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !XIAOMI_DOMAIN.test(url.hostname)) {
    throw new Error("Unexpected Xiaomi authentication destination");
  }
  return url;
}

export class SimpleCookieJar {
  private cookies = new Map<string, { cookie: Bun.Cookie; host: string; path: string; expires: number }>();

  public setCookies(headers: string[], source: string): void {
    const url = xiaomiUrl(source);
    for (const header of headers) {
      const cookie = Bun.Cookie.parse(header);
      const host = cookie.domain?.toLowerCase().replace(/^\./, "") || url.hostname;
      if (host !== url.hostname && !(url.hostname.endsWith(`.${host}`) && XIAOMI_DOMAIN.test(host))) continue;
      const defaultPath = url.pathname.slice(0, url.pathname.lastIndexOf("/")) || "/";
      const path = /;\s*path=\//i.test(header) ? cookie.path! : defaultPath;
      const key = JSON.stringify([host, path, cookie.name]);
      const expires = cookie.maxAge != null ? Date.now() + cookie.maxAge * 1000 : cookie.expires?.getTime() ?? Infinity;
      if (!cookie.value || expires <= Date.now()) this.cookies.delete(key);
      else this.cookies.set(key, { cookie, host, path, expires });
    }
  }

  private matching(destination: string) {
    const url = xiaomiUrl(destination);
    return [...this.cookies.values()].filter(({ cookie, host, path, expires }) =>
      expires > Date.now() && (url.hostname === host || (cookie.domain && url.hostname.endsWith(`.${host}`))) &&
      (url.pathname === path || url.pathname.startsWith(path.endsWith("/") ? path : path + "/"))
    ).sort((a, b) => b.path.length - a.path.length);
  }

  public getCookieHeader(destination: string): string {
    return this.matching(destination).map(({ cookie }) => `${cookie.name}=${cookie.value}`).join("; ");
  }

  public get(name: string, destination: string): string | undefined {
    return this.matching(destination).find(({ cookie }) => cookie.name === name)?.cookie.value;
  }
}

export function extractSetCookies(res: Response): string[] {
  return res.headers.getSetCookie();
}

export interface InternalSession extends QrSession {
  status: QrPollStatus;
  cUserId?: string;
  serviceToken?: string;
  error?: string;
  abortController: AbortController;
  cookieJar: SimpleCookieJar;
}

const CALLBACK_URL = "https://sgp-api.buy.mi.com/bbs/api/global/user/login-back";
const SID = "18n_bbs_global";
const SSO_LONGPOLLING_URL = `https://account.xiaomi.com/longPolling/loginUrl?sid=${SID}&_json=false&callback=${encodeURIComponent(
  CALLBACK_URL
)}`;
const SERVICELOGIN_URL = "https://account.xiaomi.com/pass/serviceLogin";
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export class QrAuthService {
  private sessions = new Map<string, InternalSession>();

  constructor() {
    // Periodic garbage collection for sessions older than 10 minutes
    setInterval(() => this.cleanupOldSessions(), 60_000).unref();
  }

  public calculateClientSign(nonce: string, ssecurity: string): string {
    const raw = `nonce=${nonce}&${ssecurity}`;
    const hash = createHash("sha1").update(raw).digest("base64");
    return encodeURIComponent(hash);
  }

  public async createSession(): Promise<QrSession> {
    const cookieJar = new SimpleCookieJar();
    const res = await fetch(SSO_LONGPOLLING_URL, {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        "User-Agent": DEFAULT_UA,
        "Accept": "application/json;charset=UTF-8",
      },
    });

    if (!res.ok) {
      throw new Error(`Failed to initialize Xiaomi QR session: HTTP ${res.status}`);
    }

    cookieJar.setCookies(extractSetCookies(res), SSO_LONGPOLLING_URL);

    const text = await res.text();
    const cleanText = text.startsWith("&&&START&&&") ? text.slice(11) : text;
    let data: any;
    try {
      data = JSON.parse(cleanText);
    } catch {
      throw new Error("Invalid QR session JSON received from Xiaomi");
    }

    if (!data?.qr || !data.lp) {
      throw new Error("Missing QR image or polling URL in Xiaomi response");
    }

    const sessionId = randomUUID();
    const session: InternalSession = {
      sessionId,
      qrUrl: xiaomiUrl(data.qr).href,
      loginUrl: data.loginUrl || "",
      lpUrl: xiaomiUrl(data.lp).href,
      timeout: Number.isFinite(data.timeout) && data.timeout > 0 ? Math.min(data.timeout, 600) : 300,
      createdAt: Date.now(),
      status: "WAITING",
      abortController: new AbortController(),
      cookieJar,
    };

    this.sessions.set(sessionId, session);
    const expiration = setTimeout(() => {
      session.status = "EXPIRED";
      session.abortController.abort();
    }, session.timeout * 1000);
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

    // Check expiration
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
      while (
        !session.abortController.signal.aborted &&
        Date.now() - startTime < maxDuration
      ) {
        try {
          const cookieHeader = session.cookieJar.getCookieHeader(session.lpUrl);
          const res = await fetch(session.lpUrl, {
            redirect: "error",
            headers: {
              "User-Agent": DEFAULT_UA,
              "Accept": "application/json;charset=UTF-8",
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            },
            signal: session.abortController.signal,
          });

          if (!res.ok) {
            await new Promise((r) => setTimeout(r, 2000));
            continue;
          }

          session.cookieJar.setCookies(extractSetCookies(res), session.lpUrl);

          const text = await res.text();
          const cleanText = text.startsWith("&&&START&&&") ? text.slice(11) : text;
          let data: any;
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
            // Approved by user on phone
            session.status = "SCANNED";
            await this.finalizeAuth(session, data);
            return;
          } else if (code === 87001) {
            // Scanned, waiting for mobile authorization confirmation
            session.status = "SCANNED";
          } else if (code === 70016) {
            // Still waiting for scan
            session.status = "WAITING";
          } else {
            session.status = "ERROR";
            session.error = "Xiaomi declined the QR polling request";
            return;
          }
          await Bun.sleep(1000);
        } catch (err: any) {
          if (session.abortController.signal.aborted) return;
          // Timeout or connection reset is normal in HTTP long polling
          await new Promise((r) => setTimeout(r, 1500));
        }
      }

      if (!session.abortController.signal.aborted && session.status !== "SUCCESS") {
        session.status = "EXPIRED";
      }
    } catch (err: any) {
      if (!session.abortController.signal.aborted) {
        session.status = "ERROR";
        session.error = err.message || "Unknown error during polling";
      }
    }
  }

  public async finalizeAuth(session: InternalSession, authData: any): Promise<void> {
    try {
      let nonce = authData?.nonce;
      let ssecurity = authData?.ssecurity;
      let location = authData?.location;
      let userId = authData?.userId ? String(authData.userId) : undefined;

      // Fallback: if tokens are missing from longPolling payload, query serviceLogin
      if (!location || !nonce || !ssecurity) {
        console.log("[QR-Auth] Missing location/nonce/ssecurity in authData. Querying serviceLogin fallback...");
        const serviceLoginUrl = `${SERVICELOGIN_URL}?sid=${SID}&_json=true`;
        const cookieHeader = session.cookieJar.getCookieHeader(serviceLoginUrl);
        const slRes = await fetch(serviceLoginUrl, {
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
          const slJson = JSON.parse(cleanSlText);
          nonce = slJson.nonce || nonce;
          ssecurity = slJson.ssecurity || ssecurity;
          location = slJson.location || location;
          if (slJson.userId) userId = String(slJson.userId);
        } catch {
          // ignore parsing error, proceed to check below
        }
      }

      if (!location || !nonce || !ssecurity) {
        const errMsg = "Missing security tokens from Xiaomi response";
        console.error(`[QR-Auth] Error: ${errMsg}`);
        session.status = "ERROR";
        session.error = errMsg;
        return;
      }

      const clientSign = this.calculateClientSign(nonce, ssecurity);
      let currentUrl = `${location}${location.includes("?") ? "&" : "?"}clientSign=${clientSign}`;

      // Follow redirect chain, accumulating cookies at each hop until final destination
      const maxRedirects = 10;
      let redirectsCount = 0;
      let lastStatus = 0;

      let extractedToken: string | undefined;
      let extractedUserId: string | undefined = userId;

      while (redirectsCount < maxRedirects) {
        redirectsCount++;
        const cookieHeader = session.cookieJar.getCookieHeader(currentUrl);

        const res = await fetch(currentUrl, {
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

        console.log(`[QR-Auth] Hop ${redirectsCount} status: ${res.status}`);

        // Check if token was set in cookies
        extractedToken =
          session.cookieJar.get("new_bbs_serviceToken", currentUrl) ||
          session.cookieJar.get("serviceToken", currentUrl) ||
          session.cookieJar.get("bbs_serviceToken", currentUrl) || extractedToken;

        extractedUserId =
          session.cookieJar.get("cUserId", currentUrl) ||
          session.cookieJar.get("userId", currentUrl) ||
          extractedUserId;

        // Follow 3xx redirects
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get("location");
          if (!loc) break;

          // Check if token was passed as a query param in redirect URL
          const next = xiaomiUrl(loc, currentUrl);
          extractedToken ||= next.searchParams.get("new_bbs_serviceToken") ||
            next.searchParams.get("serviceToken") || next.searchParams.get("token") || undefined;
          extractedUserId ||= next.searchParams.get("cUserId") || next.searchParams.get("userId") || undefined;
          currentUrl = next.href;
          continue;
        }

        // Final non-redirect response: inspect body
        const lastBody = await res.text().catch(() => "");

        // Check if token is in body JSON
        try {
          const bodyJson = JSON.parse(lastBody.startsWith("&&&START&&&") ? lastBody.slice(11) : lastBody);
          const bToken =
            bodyJson.data?.new_bbs_serviceToken ||
            bodyJson.data?.serviceToken ||
            bodyJson.new_bbs_serviceToken ||
            bodyJson.serviceToken;
          if (bToken && !extractedToken) {
            extractedToken = bToken;
          }
          const bUser = bodyJson.data?.cUserId || bodyJson.data?.userId || bodyJson.userId;
          if (bUser && !extractedUserId) {
            extractedUserId = String(bUser);
          }
        } catch {}

        break;
      }

      if (session.abortController.signal.aborted) return;
      if (!extractedToken || !extractedUserId || lastStatus < 200 || lastStatus >= 300) {
        const errDetails = `Incomplete QR authorization (hops: ${redirectsCount}, status: ${lastStatus})`;
        console.error(`[QR-Auth] Error: ${errDetails}`);
        session.status = "ERROR";
        session.error = errDetails;

        logBroadcaster.broadcast({
          id: Date.now(),
          timestamp: Date.now(),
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
      console.log(`[QR-Auth] SUCCESS! Extracted token for cUserId: ${session.cUserId}`);

      logBroadcaster.broadcast({
        id: Date.now(),
        timestamp: Date.now(),
        action: "QR_AUTH_SUCCESS",
        resultCode: 0,
        message: `Xiaomi QR login authorized successfully for Account ID ${session.cUserId}`,
        rawPayload: null,
        errorDetails: null,
      });
    } catch (err: any) {
      if (session.abortController.signal.aborted) return;
      const errMsg = "Failed to exchange Xiaomi QR authorization";
      console.error(`[QR-Auth] Exception: ${errMsg}`);
      session.status = "ERROR";
      session.error = errMsg;

      logBroadcaster.broadcast({
        id: Date.now(),
        timestamp: Date.now(),
        action: "QR_AUTH_ERROR",
        resultCode: 500,
        message: errMsg,
        rawPayload: null,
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
