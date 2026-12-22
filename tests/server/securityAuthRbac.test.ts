/**
 * Security hardening unit tests for auth, identity, RBAC routing, session
 * throttling, static file serving, and rate limiting.
 */
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { authorizeBoardRequest } from "../../server/auth.ts";
import { dispatch, type Route } from "../../server/http/router.ts";
import {
  ADMIN_IDENTITY,
  ANONYMOUS_IDENTITY,
  LOCAL_IDENTITY,
  actorFor,
  actorName,
  requireAdmin,
  resolveIdentity,
  runAs,
} from "../../server/identity.ts";
import { setCachedMembers } from "../../server/memberCache.ts";
import { checkRateLimit, resetRateLimits } from "../../server/rateLimit.ts";
import { handleSession, isLoggedIn } from "../../server/session.ts";
import { issueSession, SESSION_COOKIE } from "../../server/sessionCookie.ts";
import { resolveDistFile, tryServeStatic } from "../../server/staticServe.ts";
import type { AppDb } from "../../server/db/client.ts";

function withEnv(vars: Record<string, string | undefined>, fn: () => void | Promise<void>) {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const out = fn();
    if (out && typeof (out as Promise<void>).finally === "function") {
      return (out as Promise<void>).finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

function fakeReq(opts: {
  method?: string;
  url?: string;
  remoteAddress?: string;
  headers?: Record<string, string>;
  body?: string;
}): IncomingMessage {
  const stream = opts.body !== undefined ? Readable.from([Buffer.from(opts.body)]) : Readable.from([]);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts.headers ?? {})) {
    headers[k.toLowerCase()] = v;
  }
  return Object.assign(stream, {
    method: opts.method ?? "GET",
    url: opts.url ?? "/",
    headers,
    socket: { remoteAddress: opts.remoteAddress ?? "127.0.0.1", encrypted: false },
  }) as unknown as IncomingMessage;
}

function fakeRes() {
  const headers = new Map<string, string>();
  const chunks: Buffer[] = [];
  const stream = new PassThrough();
  stream.on("data", (chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  const res = Object.assign(stream, {
    statusCode: 200,
    headersSent: false,
    setHeader(name: string, value: string | number | readonly string[]) {
      headers.set(name.toLowerCase(), Array.isArray(value) ? value.join(", ") : String(value));
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
  });
  return {
    res: res as unknown as ServerResponse,
    headers,
    bodyText: () => Buffer.concat(chunks).toString("utf8"),
    bodyJson: () => JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
    done: () =>
      new Promise<void>((resolve) => {
        if (stream.writableEnded) resolve();
        else stream.once("finish", () => resolve());
      }),
  };
}

describe("identity fail-closed and requireAdmin", () => {
  it("maps anonymous identity and actor names", () => {
    expect(ANONYMOUS_IDENTITY).toEqual({ kind: "anonymous", name: "未登录", role: "none" });
    expect(actorFor(ANONYMOUS_IDENTITY)).toBe("anonymous");
    expect(actorName("anonymous")).toBe("未登录");
  });

  it("resolveIdentity fails closed when BOARD_API_TOKEN is set", async () => {
    await withEnv({ BOARD_API_TOKEN: "test-board-token-1234" }, () => {
      const memberId = "11111111-1111-4111-8111-111111111111";
      setCachedMembers([
        { id: memberId, name: "Acme Member", role: "member", disabled: false, passwordVersion: 1000 },
      ]);

      expect(resolveIdentity(fakeReq({}))).toEqual(ANONYMOUS_IDENTITY);
      expect(resolveIdentity(fakeReq({ headers: { cookie: `${SESSION_COOKIE}=tampered` } }))).toEqual(
        ANONYMOUS_IDENTITY,
      );
      expect(resolveIdentity(fakeReq({ headers: { "x-board-token": "wrong" } }))).toEqual(ANONYMOUS_IDENTITY);
      expect(resolveIdentity(fakeReq({ headers: { "x-board-token": "test-board-token-1234" } }))).toEqual(
        ADMIN_IDENTITY,
      );

      const adminCookie = issueSession("test-board-token-1234", false).value;
      expect(resolveIdentity(fakeReq({ headers: { cookie: `${SESSION_COOKIE}=${adminCookie}` } }))).toEqual(
        ADMIN_IDENTITY,
      );

      const memberCookie = issueSession("test-board-token-1234", false, Date.now(), {
        id: memberId,
        passwordVersion: 1000,
      }).value;
      expect(resolveIdentity(fakeReq({ headers: { cookie: `${SESSION_COOKIE}=${memberCookie}` } }))).toEqual({
        kind: "member",
        id: memberId,
        name: "Acme Member",
        role: "member",
      });

      // Disabled or removed member fails closed to ANONYMOUS_IDENTITY.
      setCachedMembers([]);
      expect(resolveIdentity(fakeReq({ headers: { cookie: `${SESSION_COOKIE}=${memberCookie}` } }))).toEqual(
        ANONYMOUS_IDENTITY,
      );
    });

    await withEnv({ BOARD_API_TOKEN: undefined }, () => {
      expect(resolveIdentity(fakeReq({}))).toEqual(LOCAL_IDENTITY);
    });
  });

  it("requireAdmin rejects member and anonymous with 403 admin_only", () => {
    for (const who of [
      ANONYMOUS_IDENTITY,
      { kind: "member" as const, id: "22222222-2222-4222-8222-222222222222", name: "Bob", role: "member" as const },
    ]) {
      const mock = fakeRes();
      const ok = runAs(who, () => requireAdmin(mock.res));
      expect(ok).toBe(false);
      expect(mock.res.statusCode).toBe(403);
      expect(mock.bodyJson()).toMatchObject({ ok: false, code: "admin_only" });
    }
    for (const who of [ADMIN_IDENTITY, LOCAL_IDENTITY]) {
      const mock = fakeRes();
      expect(runAs(who, () => requireAdmin(mock.res))).toBe(true);
    }
  });
});

describe("router role enforcement", () => {
  it("blocks non-admin before calling handler on role: admin routes", async () => {
    let called = false;
    const routes: Route[] = [
      {
        method: "POST",
        pattern: "/api/admin-only",
        role: "admin",
        handle: async () => {
          called = true;
        },
      },
    ];
    const denied = fakeRes();
    const handled = await runAs(
      { kind: "member", id: "33333333-3333-4333-8333-333333333333", name: "Carol", role: "member" },
      () =>
        dispatch(routes, {
          req: fakeReq({ method: "POST", url: "/api/admin-only" }),
          res: denied.res,
          url: new URL("http://127.0.0.1/api/admin-only"),
          path: "/api/admin-only",
          db: {} as AppDb,
        }),
    );
    expect(handled).toBe(true);
    expect(called).toBe(false);
    expect(denied.res.statusCode).toBe(403);
    expect(denied.bodyJson()).toMatchObject({ ok: false, code: "admin_only" });

    const allowed = fakeRes();
    await runAs(ADMIN_IDENTITY, () =>
      dispatch(routes, {
        req: fakeReq({ method: "POST", url: "/api/admin-only" }),
        res: allowed.res,
        url: new URL("http://127.0.0.1/api/admin-only"),
        path: "/api/admin-only",
        db: {} as AppDb,
      }),
    );
    expect(called).toBe(true);
  });
});

describe("API_TRUSTED_CIDRS narrowing", () => {
  it("trusts only configured CIDRs / exact IPs when set", () => {
    withEnv(
      {
        BOARD_API_TOKEN: undefined,
        API_TRUST_CONTAINER_NETWORK: "1",
        API_TRUSTED_CIDRS: "172.18.0.0/16, 10.1.2.3, fd00::1",
      },
      () => {
        expect(authorizeBoardRequest(fakeReq({ remoteAddress: "172.18.5.9" }), "/api/orders").ok).toBe(true);
        expect(authorizeBoardRequest(fakeReq({ remoteAddress: "::ffff:172.18.0.1" }), "/api/orders").ok).toBe(true);
        expect(authorizeBoardRequest(fakeReq({ remoteAddress: "10.1.2.3" }), "/api/orders").ok).toBe(true);
        expect(authorizeBoardRequest(fakeReq({ remoteAddress: "::ffff:10.1.2.3" }), "/api/orders").ok).toBe(true);
        expect(authorizeBoardRequest(fakeReq({ remoteAddress: "fd00::1" }), "/api/orders").ok).toBe(true);

        // Other private networks are rejected when narrowed by API_TRUSTED_CIDRS.
        expect(authorizeBoardRequest(fakeReq({ remoteAddress: "172.17.0.1" }), "/api/orders").ok).toBe(false);
        expect(authorizeBoardRequest(fakeReq({ remoteAddress: "10.0.2.2" }), "/api/orders").ok).toBe(false);
        expect(authorizeBoardRequest(fakeReq({ remoteAddress: "192.168.1.5" }), "/api/orders").ok).toBe(false);
        expect(authorizeBoardRequest(fakeReq({ remoteAddress: "fd00::2" }), "/api/orders").ok).toBe(false);
      },
    );

    // Invalid CIDR fails closed instead of falling back to all private networks.
    withEnv(
      {
        BOARD_API_TOKEN: undefined,
        API_TRUST_CONTAINER_NETWORK: "1",
        API_TRUSTED_CIDRS: "172.18.0.0/99,not-an-ip",
      },
      () => {
        expect(authorizeBoardRequest(fakeReq({ remoteAddress: "172.18.0.1" }), "/api/orders").ok).toBe(false);
      },
    );
  });
});

describe("session throttling and input hardening", () => {
  it("rate-limits wrong X-Board-Token on GET /api/session and keeps isLoggedIn cookie-only", async () => {
    resetRateLimits();
    await withEnv({ BOARD_API_TOKEN: "test-session-secret-1234", API_RATE_MAX_BOARD_TOKEN: "2" }, async () => {
      // isLoggedIn ignores header tokens to prevent unthrottled callers.
      expect(isLoggedIn(fakeReq({ headers: { "x-board-token": "test-session-secret-1234" } }))).toBe(false);

      const good = fakeRes();
      await handleSession(
        fakeReq({ url: "/api/session", remoteAddress: "10.0.0.5", headers: { "x-board-token": "test-session-secret-1234" } }),
        good.res,
      );
      expect(good.res.statusCode).toBe(200);
      expect(good.bodyJson()).toMatchObject({ loggedIn: true, user: { kind: "admin", role: "admin" } });

      for (let i = 0; i < 2; i++) {
        const bad = fakeRes();
        await handleSession(
          fakeReq({ url: "/api/session", remoteAddress: "10.0.0.5", headers: { "x-board-token": `wrong-${i}` } }),
          bad.res,
        );
        expect(bad.res.statusCode).toBe(200);
        expect(bad.bodyJson()).toMatchObject({ loggedIn: false, user: null });
      }

      const locked = fakeRes();
      await handleSession(
        fakeReq({ url: "/api/session", remoteAddress: "10.0.0.5", headers: { "x-board-token": "test-session-secret-1234" } }),
        locked.res,
      );
      expect(locked.res.statusCode).toBe(429);
      expect(locked.bodyJson()).toMatchObject({ ok: false, code: "rate_limited" });
      expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);

      // Valid session cookie still works even while header token guesses are rate-limited.
      const cookie = issueSession("test-session-secret-1234", false).value;
      const viaCookie = fakeRes();
      await handleSession(
        fakeReq({ url: "/api/session", remoteAddress: "10.0.0.5", headers: { cookie: `${SESSION_COOKIE}=${cookie}` } }),
        viaCookie.res,
      );
      expect(viaCookie.res.statusCode).toBe(200);
      expect(viaCookie.bodyJson()).toMatchObject({ loggedIn: true });
    });
  });

  it("handles null JSON body and oversized member password without crashing or running scrypt", async () => {
    resetRateLimits();
    await withEnv({ BOARD_API_TOKEN: "test-session-secret-1234", API_RATE_MAX_LOGIN: "10" }, async () => {
      const nullRes = fakeRes();
      await handleSession(
        fakeReq({ method: "POST", url: "/api/session", remoteAddress: "10.0.0.6", body: "null" }),
        nullRes.res,
        null,
      );
      expect(nullRes.res.statusCode).toBe(401);
      expect(nullRes.bodyJson()).toMatchObject({ ok: false, code: "wrong_password" });

      const dbThatThrows = new Proxy(
        {},
        {
          get() {
            throw new Error("verifyMemberLogin should not query db for >256 char passwords");
          },
        },
      ) as AppDb;
      const longRes = fakeRes();
      await handleSession(
        fakeReq({
          method: "POST",
          url: "/api/session",
          remoteAddress: "10.0.0.6",
          body: JSON.stringify({ name: "Mia", password: "a".repeat(257) }),
        }),
        longRes.res,
        dbThatThrows,
      );
      expect(longRes.res.statusCode).toBe(401);
      expect(longRes.bodyJson()).toMatchObject({ ok: false, code: "wrong_password" });
    });
  });
});

describe("staticServe security hardening", () => {
  it("blocks malformed encodings, null bytes, encoded /api paths, and escaping symlinks", async () => {
    const base = mkdtempSync(join(tmpdir(), "wuliu-sec-static-"));
    const dist = join(base, "dist");
    const outside = join(base, "secret.txt");
    try {
      mkdirSync(join(dist, "assets"), { recursive: true });
      writeFileSync(join(dist, "index.html"), "<html>ok</html>");
      writeFileSync(join(dist, "assets", "icon.svg"), "<svg></svg>");
      writeFileSync(outside, "top-secret");
      symlinkSync(outside, join(dist, "assets", "escape.js"));

      expect(resolveDistFile(dist, "/%E0%A4%A")).toBeNull();
      expect(resolveDistFile(dist, "/index.html%00.js")).toBeNull();
      expect(resolveDistFile(dist, "/assets/escape.js")).toBeNull();
      expect(resolveDistFile(join(base, "missing"), "/")).toBeNull();

      // Encoded /api path must be refused by tryServeStatic before SPA fallback.
      const apiMock = fakeRes();
      expect(tryServeStatic(fakeReq({ url: "/%61pi/orders" }), apiMock.res, dist)).toBe(false);

      // SVG responses include strict sandbox CSP.
      const svgMock = fakeRes();
      expect(tryServeStatic(fakeReq({ url: "/assets/icon.svg" }), svgMock.res, dist)).toBe(true);
      await svgMock.done();
      expect(svgMock.headers.get("content-security-policy")).toBe(
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      );

      // Escaping index.html symlink is rejected for both "/" and SPA routes.
      rmSync(join(dist, "index.html"));
      symlinkSync(outside, join(dist, "index.html"));
      expect(resolveDistFile(dist, "/")).toBeNull();
      expect(resolveDistFile(dist, "/board")).toBeNull();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("rateLimit defaults and bounded cache", () => {
  it("enforces new defaults and caps bucket count cleanly", () => {
    resetRateLimits();
    for (let i = 0; i < 15; i++) expect(checkRateLimit("mail_count", "u1").ok).toBe(true);
    expect(checkRateLimit("mail_count", "u1").ok).toBe(false);

    resetRateLimits();
    for (let i = 0; i < 30; i++) expect(checkRateLimit("ai_call", "u1").ok).toBe(true);
    expect(checkRateLimit("ai_call", "u1").ok).toBe(false);

    resetRateLimits();
    for (let i = 0; i < 30; i++) expect(checkRateLimit("track_query", "u1").ok).toBe(true);
    expect(checkRateLimit("track_query", "u1").ok).toBe(false);

    resetRateLimits();
    for (let i = 0; i < 120; i++) expect(checkRateLimit("webhook_ingest", "u1").ok).toBe(true);
    expect(checkRateLimit("webhook_ingest", "u1").ok).toBe(false);

    // Inserting more than MAX_BUCKETS (4096) evicts oldest entries.
    resetRateLimits();
    for (let i = 0; i < 4200; i++) {
      expect(checkRateLimit("login", `ip-${i}`).ok).toBe(true);
    }
    // Exhaust ip-4199 to prove recent entry is still tracked, while oldest ip-0 was evicted.
    for (let i = 0; i < 9; i++) {
      expect(checkRateLimit("login", "ip-4199").ok).toBe(true);
    }
    expect(checkRateLimit("login", "ip-4199").ok).toBe(false);
    expect(checkRateLimit("login", "ip-0").ok).toBe(true);
  });
});
