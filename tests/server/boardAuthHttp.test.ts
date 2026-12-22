/**
 * T14: live HTTP — unauthenticated callers cannot read orders / mail or trigger sync.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestServer, type TestServer } from "./helpers/testServer.ts";
const TOKEN = "t14-http-test-token";
const HOOK = "t14-webhook-token";

describe("T14 board auth over HTTP", () => {
  let server: TestServer | null = null;
  let base = "";

  beforeAll(async () => {
    server = await startTestServer({
      name: "t14",
      
      env: {
        BOARD_API_TOKEN: TOKEN,
        TRACK_WEBHOOK_TOKEN: HOOK,
        // Few login tries a minute, so the last test can reach the limit.
        API_RATE_MAX_LOGIN: "6",
      },
      onHealth: (body) => {
        expect(body.ok).toBe(true);
        expect(body.authRequired).toBe(true);
        expect(body).not.toHaveProperty("writeFrozen");
        expect(body).not.toHaveProperty("provider");
        expect(body).not.toHaveProperty("sync");
      },
    });
    base = server.base;
  });

  afterAll(async () => {
    await server?.stop();
  }, 15_000);

  async function hit(
    path: string,
    init: RequestInit = {},
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await fetch(`${base}${path}`, init);
    let body: Record<string, unknown> = {};
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    return { status: res.status, body };
  }

  it("rejects anonymous orders / mail / sync; accepts token", async () => {
    const cases: Array<{ path: string; method?: string }> = [
      { path: "/api/orders" },
      { path: "/api/mail/sources" },
      { path: "/api/mail/sync", method: "POST" },
      { path: "/api/sync/notion", method: "POST" },
      { path: "/api/track/poll", method: "POST" },
    ];

    for (const c of cases) {
      const denied = await hit(c.path, {
        method: c.method || "GET",
        headers: { "Content-Type": "application/json" },
        body: c.method === "POST" ? "{}" : undefined,
      });
      expect(denied.status).toBe(401);
      expect(denied.body.ok).toBe(false);

      const okish = await hit(c.path, {
        method: c.method || "GET",
        headers: {
          "Content-Type": "application/json",
          "X-Board-Token": TOKEN,
        },
        body: c.method === "POST" ? "{}" : undefined,
      });
      // Auth passed — not 401 (may be 200/4xx business).
      expect(okish.status).not.toBe(401);
    }
  }, 20_000);

  it("sends the security headers on every reply, refusals and 404s included", async () => {
    const replies = [
      await fetch(`${base}/api/health`),
      await fetch(`${base}/api/orders`),
      await fetch(`${base}/api/orders`, { headers: { "X-Board-Token": TOKEN } }),
      await fetch(`${base}/api/nope`, { headers: { "X-Board-Token": TOKEN } }),
      await fetch(`${base}/api/orders`, { method: "OPTIONS" }),
    ];
    expect(replies.map((r) => r.status)).toEqual([200, 401, 200, 404, 204]);
    for (const res of replies) {
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      await res.body?.cancel();
    }
  });

  it("refuses a wrong token of any length, and accepts Bearer", async () => {
    for (const wrong of ["x", TOKEN.slice(0, -1), `${TOKEN}x`, TOKEN.toUpperCase()]) {
      expect((await hit("/api/orders", { headers: { "X-Board-Token": wrong } })).status).toBe(401);
    }
    expect((await hit("/api/orders", { headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
  });

  it("track webhook: wrong token is refused, the right one gets through", async () => {
    const post = (token: string) =>
      hit("/api/track/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Track-Webhook-Token": token },
        body: "{}",
      });
    for (const wrong of ["", "x", `${HOOK}x`, HOOK.slice(1)]) {
      expect((await post(wrong)).status).toBe(401);
    }
    // Past the token check: the empty body is what is refused now.
    expect((await post(HOOK)).status).toBe(400);
  });
  async function login(password: string, remember = false, headers: Record<string, string> = {}) {
    return fetch(`${base}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ password, remember }),
    });
  }

  it("登录: a wrong password is refused; the right one gives an HttpOnly cookie that opens the API", async () => {
    expect(await (await fetch(`${base}/api/session`)).json()).toEqual({ ok: true, authRequired: true, loggedIn: false, user: null });

    const wrong = await login("not-it");
    expect(wrong.status).toBe(401);
    expect(((await wrong.json()) as { code: string }).code).toBe("wrong_password");
    expect(wrong.headers.get("set-cookie")).toBeNull();

    const ok = await login(TOKEN);
    expect(ok.status).toBe(200);
    const setCookie = ok.headers.get("set-cookie") || "";
    expect(setCookie).toMatch(/^board_session=\d{13}\.[\w-]{16}\.[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict$/);
    expect(setCookie).not.toContain(TOKEN);
    const cookie = setCookie.split(";")[0]!;

    expect((await fetch(`${base}/api/orders`, { headers: { cookie } })).status).toBe(200);
    expect(await (await fetch(`${base}/api/session`, { headers: { cookie } })).json()).toEqual({
      ok: true,
      authRequired: true,
      loggedIn: true,
      user: { kind: "admin", name: "管理员", role: "admin" },
    });
    const settings = (await (await fetch(`${base}/api/settings`, { headers: { cookie } })).json()) as { access: unknown };
    expect(settings.access).toEqual({ authRequired: true, lan: false, urls: [], weakPassword: false, remote: { port: expect.any(Number), anyHost: false, hosts: [], lastVisit: null } });

    // A changed cookie is a login_required 401, like no cookie at all.
    const tampered = cookie.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
    const denied = await fetch(`${base}/api/orders`, { headers: { cookie: tampered } });
    expect(denied.status).toBe(401);
    expect(((await denied.json()) as { code: string }).code).toBe("login_required");
  });

  it("保持登录 30 天 sets Max-Age; 退出登录 clears the cookie", async () => {
    const ok = await login(TOKEN, true);
    expect(ok.headers.get("set-cookie")).toContain("; Max-Age=2592000");
    const out = await fetch(`${base}/api/session`, { method: "DELETE" });
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toBe("board_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
  });

  it("another website cannot log a browser in: cross-site POST refused before the password check", async () => {
    const res = await login(TOKEN, false, { "Sec-Fetch-Site": "cross-site" });
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("too many tries in a minute: 429 with Retry-After, even for the right password", async () => {
    // API_RATE_MAX_LOGIN=6 here, and the tests above made 3 tries.
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await login(`wrong-${i}`)).status);
    expect(statuses).toEqual([401, 401, 401, 429]);
    const right = await login(TOKEN);
    expect(right.status).toBe(429);
    expect(Number(right.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
