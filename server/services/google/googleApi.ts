/**
 * Google 授权与请求（v2.7.0）。
 *
 * - 授权走「桌面应用」OAuth 客户端 + 本机回调 http://127.0.0.1:<端口>/api/google/callback，
 *   带 PKCE 和一次性 state（10 分钟有效）。
 * - 访问令牌过期前自动用 refresh token 换新的；Google 回 invalid_grant（撤销了授权，
 *   或「测试中」状态的应用 7 天到期）就标记「授权已过期」，同步暂停，等重新连接。
 * - 地址可用 GOOGLE_AUTH_URL / GOOGLE_TOKEN_URL / GOOGLE_API_BASE 换掉（测试、演示用假服务）。
 */
import { createHash, randomBytes } from "node:crypto";
import { googleClient, readGoogleFile, updateGoogleFile } from "./googleStore.ts";

export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
export const BASE_SCOPES = ["openid", "email", CALENDAR_SCOPE];

const authUrl = () => process.env.GOOGLE_AUTH_URL || "https://accounts.google.com/o/oauth2/v2/auth";
const tokenUrl = () => process.env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token";
const revokeUrl = () => process.env.GOOGLE_REVOKE_URL || "https://oauth2.googleapis.com/revoke";
export const apiBase = () => (process.env.GOOGLE_API_BASE || "https://www.googleapis.com").replace(/\/+$/, "");

type Fetch = typeof fetch;
let fetchImpl: Fetch = (...args) => fetch(...args);
export function setGoogleFetchForTests(f: Fetch | null) {
  fetchImpl = f ?? ((...args) => fetch(...args));
}

export type GoogleErrorCode = "not_configured" | "not_connected" | "expired" | "http" | "network";

export class GoogleError extends Error {
  readonly code: GoogleErrorCode;
  readonly status?: number;
  constructor(message: string, code: GoogleErrorCode, status?: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function redirectUri() {
  const port = Number(process.env.API_PORT || process.env.PORT || 43125);
  return `http://127.0.0.1:${port}/api/google/callback`;
}

// ── 授权 ──────────────────────────────────────────────────────────────────

const STATE_TTL_MS = 10 * 60_000;
const pendingStates = new Map<string, { verifier: string; at: number }>();
const b64url = (b: Buffer) => b.toString("base64url");

export function startAuth(extraScopes: string[] = []): { url: string } {
  const client = googleClient();
  if (!client) throw new GoogleError("还没填 Google 应用的客户端 ID 和密钥", "not_configured");
  const now = Date.now();
  for (const [k, v] of pendingStates) if (now - v.at > STATE_TTL_MS) pendingStates.delete(k);
  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(48));
  pendingStates.set(state, { verifier, at: now });
  const scopes = [...new Set([...BASE_SCOPES, ...(readGoogleFile().account?.scopes || []), ...extraScopes])];
  const q = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: scopes.join(" "),
    access_type: "offline",
    // 每次都要 refresh token（重新连接时 Google 默认不再给）。
    prompt: "consent",
    include_granted_scopes: "true",
    state,
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
  });
  return { url: `${authUrl()}?${q}` };
}

async function postForm(url: string, form: Record<string, string>) {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new GoogleError("连不上 Google，检查网络（需要能访问 Google）后再试", "network");
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { res, json };
}

function emailFromIdToken(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split(".")[1] || "", "base64url").toString("utf8"));
    return typeof payload.email === "string" ? payload.email : null;
  } catch {
    return null;
  }
}

/** /api/google/callback: code → tokens. Returns the connected email. */
export async function finishAuth(code: string, state: string): Promise<{ email: string | null }> {
  const pending = pendingStates.get(state);
  pendingStates.delete(state);
  if (!pending || Date.now() - pending.at > STATE_TTL_MS) {
    throw new GoogleError("这次连接已过期或不是从看板发起的，请回看板重新点「连接 Google 账号」", "http", 400);
  }
  const client = googleClient();
  if (!client) throw new GoogleError("还没填 Google 应用的客户端 ID 和密钥", "not_configured");
  const { res, json } = await postForm(tokenUrl(), {
    code,
    client_id: client.clientId,
    client_secret: client.clientSecret,
    redirect_uri: redirectUri(),
    grant_type: "authorization_code",
    code_verifier: pending.verifier,
  });
  if (!res.ok || typeof json.access_token !== "string") {
    throw new GoogleError(`Google 没有完成授权（${String(json.error_description || json.error || res.status)}）`, "http", res.status);
  }
  const prev = readGoogleFile();
  const email = emailFromIdToken(json.id_token);
  const sameAccount = Boolean(
    prev.account?.email && email && prev.account.email.toLowerCase() === email.toLowerCase(),
  );
  const refresh =
    typeof json.refresh_token === "string"
      ? json.refresh_token
      : sameAccount
        ? prev.tokens?.refreshToken
        : undefined;
  if (!refresh) throw new GoogleError("Google 没有给长期授权，请在 Google 账号里移除本应用的权限后重新连接", "http", 400);
  const scopes = typeof json.scope === "string" ? json.scope.split(/\s+/).filter(Boolean) : BASE_SCOPES;
  updateGoogleFile((f) => {
    // 换了账号：旧账号里的日历和对应表都不能再用。
    if (f.account?.email && email && f.account.email.toLowerCase() !== email.toLowerCase()) f.calendarId = null;
    f.tokens = {
      refreshToken: refresh,
      accessToken: json.access_token as string,
      expiresAt: Date.now() + Number(json.expires_in || 3600) * 1000,
    };
    f.account = { email, scopes, connectedAt: new Date().toISOString() };
    f.expired = false;
    f.lastError = null;
  });
  return { email };
}

export async function disconnect(): Promise<void> {
  const f = readGoogleFile();
  const token = f.tokens?.refreshToken;
  updateGoogleFile((g) => {
    g.tokens = null;
    g.account = null;
    g.expired = false;
    g.lastError = null;
  });
  if (token) {
    // 尽力撤销；失败（离线）也算断开：令牌已经从本机删掉了。
    await postForm(revokeUrl(), { token }).catch(() => undefined);
  }
}

// ── 带授权的请求 ──────────────────────────────────────────────────────────

let refreshing: Promise<string> | null = null;

async function accessToken(force = false): Promise<string> {
  const f = readGoogleFile();
  if (!f.tokens) throw new GoogleError("还没连接 Google 账号", "not_connected");
  if (f.expired) throw new GoogleError("Google 授权已过期，请重新连接", "expired");
  if (!force && f.tokens.accessToken && f.tokens.expiresAt - Date.now() > 60_000) return f.tokens.accessToken;
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const client = googleClient();
    if (!client) throw new GoogleError("还没填 Google 应用的客户端 ID 和密钥", "not_configured");
    const { res, json } = await postForm(tokenUrl(), {
      client_id: client.clientId,
      client_secret: client.clientSecret,
      refresh_token: f.tokens!.refreshToken,
      grant_type: "refresh_token",
    });
    if (json.error === "invalid_grant" || json.error === "unauthorized_client") {
      updateGoogleFile((g) => {
        g.expired = true;
        g.lastError = "Google 授权已过期，同步已暂停";
      });
      throw new GoogleError("Google 授权已过期，请重新连接", "expired");
    }
    if (!res.ok || typeof json.access_token !== "string") {
      throw new GoogleError(`Google 换取令牌失败（${String(json.error || res.status)}）`, "http", res.status);
    }
    const token = json.access_token as string;
    updateGoogleFile((g) => {
      if (g.tokens) {
        g.tokens.accessToken = token;
        g.tokens.expiresAt = Date.now() + Number(json.expires_in || 3600) * 1000;
      }
    });
    return token;
  })();
  try {
    return await refreshing;
  } finally {
    refreshing = null;
  }
}

/** JSON request to a Google API (path under GOOGLE_API_BASE). 401 → refresh once. */
export async function googleJson<T = Record<string, unknown>>(
  path: string,
  init: { method?: string; body?: unknown; query?: Record<string, string>; base?: string } = {},
): Promise<{ status: number; json: T }> {
  const url = `${init.base ?? apiBase()}${path}${init.query ? `?${new URLSearchParams(init.query)}` : ""}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await accessToken(attempt > 0);
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: init.method || "GET",
        headers: {
          authorization: `Bearer ${token}`,
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new GoogleError("连不上 Google，检查网络后再试", "network");
    }
    if (res.status === 401 && attempt === 0) continue;
    const text = await res.text();
    let json = {} as T;
    try {
      json = text ? (JSON.parse(text) as T) : json;
    } catch {
      /* non-JSON error page */
    }
    return { status: res.status, json };
  }
  throw new GoogleError("Google 拒绝了请求（授权可能已失效）", "http", 401);
}
