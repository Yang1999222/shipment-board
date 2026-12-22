import { describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dispatch, matchRoute, type Route } from "../../server/http/router.ts";
import { ROUTES } from "../../server/routes/index.ts";
import type { AppDb } from "../../server/db/client.ts";

function fakeRes() {
  const res = {
    headersSent: false,
    writableEnded: false,
    body: "" as string,
    end(data?: string) {
      res.body = data || "";
      res.headersSent = true;
      res.writableEnded = true;
    },
  };
  return res;
}

function ctx(method: string, path: string) {
  const res = fakeRes();
  return {
    res,
    base: {
      req: { method } as IncomingMessage,
      res: res as unknown as ServerResponse,
      url: new URL(`http://127.0.0.1${path}`),
      path,
      db: {} as AppDb,
    },
  };
}

describe("router.dispatch", () => {
  const seen: string[] = [];
  const routes: Route[] = [
    {
      method: "GET",
      pattern: "/api/a",
      handle: async ({ res }) => {
        seen.push("a");
        res.end("a");
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/items\/([^/]+)\/done$/,
      handle: async ({ res, match }) => {
        seen.push(`done:${match[1]}`);
        res.end("done");
      },
    },
    {
      method: "GET",
      pattern: "/api/fallthrough",
      handle: async () => {
        seen.push("skipped");
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/fall/,
      handle: async ({ res }) => {
        seen.push("caught");
        res.end("caught");
      },
    },
  ];

  it("matches exact paths and method", async () => {
    const { base, res } = ctx("GET", "/api/a");
    expect(await dispatch(routes, base)).toBe(true);
    expect(res.body).toBe("a");
    const post = ctx("POST", "/api/a");
    expect(await dispatch(routes, post.base)).toBe(false);
  });

  it("passes RegExp captures", async () => {
    const { base } = ctx("POST", "/api/items/42/done");
    expect(await dispatch(routes, base)).toBe(true);
    expect(seen).toContain("done:42");
  });

  it("falls through when a handler does not respond", async () => {
    const { base, res } = ctx("GET", "/api/fallthrough");
    expect(await dispatch(routes, base)).toBe(true);
    expect(seen.slice(-2)).toEqual(["skipped", "caught"]);
    expect(res.body).toBe("caught");
  });

  it("reports no match", async () => {
    expect(await dispatch(routes, ctx("GET", "/api/none").base)).toBe(false);
  });
});

describe("ROUTES table", () => {
  const key = (r: Route) => `${r.method} ${String(r.pattern)}`;

  it("has no duplicate method + pattern", () => {
    const keys = ROUTES.map(key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("every path is claimed by exactly one route per method", () => {
    const samplePath = (r: Route) =>
      typeof r.pattern === "string"
        ? r.pattern
        : r.pattern.source
            .replace(/^\^/, "")
            .replace(/\$$/, "")
            .replace(/\(\[\^\/\]\+\)/g, "sample-id")
            .replaceAll("([0-9a-f-]{36})", "00000000-0000-4000-8000-000000000000")
            .replace(/\\\//g, "/");
    const clashes: string[] = [];
    for (const r of ROUTES) {
      const path = samplePath(r);
      const hits = ROUTES.filter((o) => matchRoute(o, r.method, path));
      if (hits.length !== 1) clashes.push(`${r.method} ${path} → ${hits.map(key).join(" | ")}`);
    }
    expect(clashes).toEqual([]);
  });

  it("keeps the endpoints the UI depends on", () => {
    const has = (method: string, path: string) =>
      ROUTES.some((r) => matchRoute(r, method, path));
    for (const [m, p] of [
      ["GET", "/api/health"],
      ["GET", "/api/orders"],
      ["POST", "/api/mail/sync"],
      ["GET", "/api/track"],
      ["GET", "/api/track/providers"],
      ["POST", "/api/parse-paste"],
      ["POST", "/api/track/webhook"],
      ["PUT", "/api/orders/x/allocations"],
      ["DELETE", "/api/orders/x/packages/y"],
      ["GET", "/api/ledger/export"],
    ]) {
      expect(has(m!, p!), `${m} ${p}`).toBe(true);
    }
  });
});
