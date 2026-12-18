import { describe, expect, it } from "vitest";
import type { IncomingMessage } from "node:http";
import { authorizeBoardRequest, tokensMatch } from "../../server/auth.ts";
import { issueSession } from "../../server/sessionCookie.ts";

function fakeReq(opts: {
  remoteAddress?: string;
  token?: string;
  bearer?: string;
  cookie?: string;
}): IncomingMessage {
  const headers: Record<string, string> = {};
  if (opts.token) headers["x-board-token"] = opts.token;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.cookie) headers.cookie = opts.cookie;
  return {
    socket: { remoteAddress: opts.remoteAddress || "127.0.0.1" },
    headers,
  } as unknown as IncomingMessage;
}

describe("tokensMatch", () => {
  it("matches only the same non-empty token", () => {
    expect(tokensMatch("abc-123", "abc-123")).toBe(true);
    expect(tokensMatch("abc-124", "abc-123")).toBe(false);
    // Different lengths are compared safely (hashed first), not thrown on.
    expect(tokensMatch("abc", "abc-123")).toBe(false);
    expect(tokensMatch("abc-123-and-more", "abc-123")).toBe(false);
    expect(tokensMatch("", "abc-123")).toBe(false);
    expect(tokensMatch("", "")).toBe(false);
  });
});

describe("authorizeBoardRequest", () => {
  it("accepts the 登录 session cookie instead of the password header", () => {
    const prev = process.env.BOARD_API_TOKEN;
    process.env.BOARD_API_TOKEN = "secret-password";
    try {
      const { value } = issueSession("secret-password", false);
      expect(authorizeBoardRequest(fakeReq({ cookie: `board_session=${value}` }), "/api/orders")).toEqual({ ok: true });
      // Signed under another password, or no cookie: login_required.
      const other = issueSession("old-password", false).value;
      for (const cookie of [`board_session=${other}`, "board_session=garbage", undefined]) {
        expect(authorizeBoardRequest(fakeReq({ cookie }), "/api/orders")).toMatchObject({
          ok: false,
          status: 401,
          code: "login_required",
        });
      }
      // 登录 itself answers without a login.
      expect(authorizeBoardRequest(fakeReq({}), "/api/session")).toEqual({ ok: true });
    } finally {
      if (prev === undefined) delete process.env.BOARD_API_TOKEN;
      else process.env.BOARD_API_TOKEN = prev;
    }
  });

  it("allows health without token", () => {
    const prev = process.env.BOARD_API_TOKEN;
    process.env.BOARD_API_TOKEN = "secret";
    try {
      expect(authorizeBoardRequest(fakeReq({}), "/api/health")).toEqual({
        ok: true,
      });
    } finally {
      if (prev === undefined) delete process.env.BOARD_API_TOKEN;
      else process.env.BOARD_API_TOKEN = prev;
    }
  });

  it("requires matching token when configured", () => {
    const prev = process.env.BOARD_API_TOKEN;
    process.env.BOARD_API_TOKEN = "secret";
    try {
      expect(
        authorizeBoardRequest(fakeReq({}), "/api/orders").ok,
      ).toBe(false);
      expect(
        authorizeBoardRequest(fakeReq({ token: "secret" }), "/api/orders"),
      ).toEqual({ ok: true });
      expect(
        authorizeBoardRequest(fakeReq({ bearer: "secret" }), "/api/orders"),
      ).toEqual({ ok: true });
    } finally {
      if (prev === undefined) delete process.env.BOARD_API_TOKEN;
      else process.env.BOARD_API_TOKEN = prev;
    }
  });

  it("rejects non-loopback when token unset", () => {
    const prev = process.env.BOARD_API_TOKEN;
    delete process.env.BOARD_API_TOKEN;
    try {
      expect(
        authorizeBoardRequest(
          fakeReq({ remoteAddress: "10.0.0.8" }),
          "/api/orders",
        ).ok,
      ).toBe(false);
      expect(
        authorizeBoardRequest(
          fakeReq({ remoteAddress: "127.0.0.1" }),
          "/api/orders",
        ),
      ).toEqual({ ok: true });
    } finally {
      if (prev === undefined) delete process.env.BOARD_API_TOKEN;
      else process.env.BOARD_API_TOKEN = prev;
    }
  });

  it("T14: without token, rejects orders / mail originals / sync triggers", () => {
    const prev = process.env.BOARD_API_TOKEN;
    process.env.BOARD_API_TOKEN = "t14-secret";
    try {
      const paths = [
        "/api/orders",
        "/api/mail/sources/abc",
        "/api/mail/sync",
        "/api/sync/notion",
        "/api/track/poll",
        "/api/ops/observation",
      ];
      for (const path of paths) {
        const denied = authorizeBoardRequest(fakeReq({}), path);
        expect(denied.ok).toBe(false);
        if (!denied.ok) expect(denied.status).toBe(401);
        expect(
          authorizeBoardRequest(fakeReq({ token: "t14-secret" }), path),
        ).toEqual({ ok: true });
      }
      // Health stays anonymous; webhook uses its own token.
      expect(authorizeBoardRequest(fakeReq({}), "/api/health")).toEqual({
        ok: true,
      });
      expect(authorizeBoardRequest(fakeReq({}), "/api/track/webhook")).toEqual({
        ok: true,
      });
    } finally {
      if (prev === undefined) delete process.env.BOARD_API_TOKEN;
      else process.env.BOARD_API_TOKEN = prev;
    }
  });
});


describe("API_TRUST_CONTAINER_NETWORK (compose.yaml)", () => {
  const withEnv = (vars: Record<string, string | undefined>, fn: () => void) => {
    const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      fn();
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };

  it("rejects the docker gateway by default", () => {
    withEnv({ BOARD_API_TOKEN: undefined, API_TRUST_CONTAINER_NETWORK: undefined }, () => {
      const d = authorizeBoardRequest(fakeReq({ remoteAddress: "172.17.0.1" }), "/api/orders");
      expect(d.ok).toBe(false);
    });
  });

  it("accepts private-network callers when opted in", () => {
    withEnv({ BOARD_API_TOKEN: undefined, API_TRUST_CONTAINER_NETWORK: "1" }, () => {
      for (const addr of ["172.17.0.1", "::ffff:192.168.65.1", "10.0.2.2", "fd00::1"]) {
        expect(authorizeBoardRequest(fakeReq({ remoteAddress: addr }), "/api/orders").ok).toBe(true);
      }
    });
  });

  it("still rejects public addresses when opted in", () => {
    withEnv({ BOARD_API_TOKEN: undefined, API_TRUST_CONTAINER_NETWORK: "1" }, () => {
      for (const addr of ["8.8.8.8", "172.32.0.1", "::ffff:1.2.3.4", "2001:db8::1"]) {
        expect(authorizeBoardRequest(fakeReq({ remoteAddress: addr }), "/api/orders").ok).toBe(false);
      }
    });
  });

  it("a configured token still wins", () => {
    withEnv({ BOARD_API_TOKEN: "secret", API_TRUST_CONTAINER_NETWORK: "1" }, () => {
      expect(authorizeBoardRequest(fakeReq({ remoteAddress: "172.17.0.1" }), "/api/orders").ok).toBe(false);
    });
  });
});
