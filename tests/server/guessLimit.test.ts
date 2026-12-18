/** v2.36.1 猜令牌限流：X-Board-Token / Bearer 和查件推送令牌，每分钟每地址错 10 次后先不答。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { authorizeBoardRequest } from "../../server/auth.ts";
import { checkRateLimit, peekRateLimit, recordRateLimitHit, resetRateLimits } from "../../server/rateLimit.ts";
import { issueSession } from "../../server/sessionCookie.ts";
import { dispatch } from "../../server/http/router.ts";
import { ROUTES } from "../../server/routes/index.ts";
import type { AppDb } from "../../server/db/client.ts";

function fakeReq(headers: Record<string, string>, remoteAddress = "203.0.113.7"): IncomingMessage {
  return { socket: { remoteAddress }, headers } as unknown as IncomingMessage;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
async function webhook(token: string, remoteAddress: string) {
  const headers: Record<string, string> = {};
  let text = "";
  const res = {
    statusCode: 0,
    headersSent: false,
    writableEnded: false,
    req: { headers: {} },
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    end(data?: string) {
      text = String(data || "");
      res.headersSent = true;
      res.writableEnded = true;
    },
  };
  const req = {
    method: "POST",
    headers: { "content-type": "application/json", "x-webhook-token": token },
    socket: { remoteAddress },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from("{}");
    },
    on() {
      return req;
    },
  };
  const url = new URL("http://127.0.0.1/api/track/webhook");
  await dispatch(ROUTES, { req: req as unknown as IncomingMessage, res: res as unknown as ServerResponse, url, path: url.pathname, db: null as unknown as AppDb });
  return { status: res.statusCode, headers, json: JSON.parse(text || "null") as any };
}

describe("猜令牌限流", () => {
  const prev = { board: process.env.BOARD_API_TOKEN, hook: process.env.TRACK_WEBHOOK_TOKEN };
  beforeEach(() => {
    resetRateLimits();
    process.env.BOARD_API_TOKEN = "demo-board-password";
    process.env.TRACK_WEBHOOK_TOKEN = "demo-webhook-token";
  });
  afterEach(() => {
    resetRateLimits();
    if (prev.board === undefined) delete process.env.BOARD_API_TOKEN;
    else process.env.BOARD_API_TOKEN = prev.board;
    if (prev.hook === undefined) delete process.env.TRACK_WEBHOOK_TOKEN;
    else process.env.TRACK_WEBHOOK_TOKEN = prev.hook;
  });

  it("peek does not count; record does", () => {
    for (let i = 0; i < 20; i++) expect(peekRateLimit("login", "k").ok).toBe(true);
    for (let i = 0; i < 10; i++) recordRateLimitHit("login", "k");
    const p = peekRateLimit("login", "k");
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.retryAfterSec).toBeGreaterThan(0);
    expect(peekRateLimit("login", "other").ok).toBe(true);
  });

  it("locks out an address after 10 wrong board tokens, even for the right one", () => {
    const path = "/api/orders";
    // A right token never counts.
    for (let i = 0; i < 15; i++) expect(authorizeBoardRequest(fakeReq({ "x-board-token": "demo-board-password" }), path)).toEqual({ ok: true });
    for (let i = 0; i < 10; i++) {
      expect(authorizeBoardRequest(fakeReq({ authorization: `Bearer wrong-${i}` }), path)).toMatchObject({ ok: false, status: 401, code: "login_required" });
    }
    const locked = authorizeBoardRequest(fakeReq({ "x-board-token": "demo-board-password" }), path);
    expect(locked).toMatchObject({ ok: false, status: 429, code: "rate_limited" });
    expect((locked as { retryAfterSec?: number }).retryAfterSec).toBeGreaterThan(0);
    // Another address is not affected.
    expect(authorizeBoardRequest(fakeReq({ "x-board-token": "demo-board-password" }, "198.51.100.9"), path)).toEqual({ ok: true });
    // A logged-in page (session cookie, no header) keeps working.
    const { value } = issueSession("demo-board-password", false);
    expect(authorizeBoardRequest(fakeReq({ cookie: `board_session=${value}` }), path)).toEqual({ ok: true });
    // Asking without any token (a logged-out page polling) is not a guess.
    resetRateLimits();
    for (let i = 0; i < 30; i++) expect(authorizeBoardRequest(fakeReq({}), path)).toMatchObject({ status: 401 });
    expect(peekRateLimit("board_token", "203.0.113.7").ok).toBe(true);
  });

  it("is counted apart from the 登录 form", () => {
    for (let i = 0; i < 10; i++) expect(checkRateLimit("login", "203.0.113.7").ok).toBe(true);
    expect(authorizeBoardRequest(fakeReq({ "x-board-token": "demo-board-password" }), "/api/orders")).toEqual({ ok: true });
    for (let i = 0; i < 10; i++) authorizeBoardRequest(fakeReq({ "x-board-token": `wrong-${i}` }), "/api/orders");
    expect(checkRateLimit("login", "198.51.100.20").ok).toBe(true);
  });

  it("locks out wrong webhook tokens per address", async () => {
    for (let i = 0; i < 10; i++) expect((await webhook(`bad-${i}`, "203.0.113.8")).status).toBe(401);
    const r = await webhook("demo-webhook-token", "203.0.113.8");
    expect(r.status).toBe(429);
    expect(r.json.code).toBe("rate_limited");
    expect(Number(r.headers["retry-after"])).toBeGreaterThan(0);
    // Right token from another address gets past the check (400: empty body).
    expect((await webhook("demo-webhook-token", "198.51.100.10")).status).toBe(400);
  });
});
