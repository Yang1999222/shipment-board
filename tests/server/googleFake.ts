/** Shared by the Google tests: an in-memory Google (OAuth + Calendar + Drive) and an HTTP helper. */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppDb } from "../../server/db/client.ts";
import { dispatch } from "../../server/http/router.ts";
import { ROUTES } from "../../server/routes/index.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function call(db: AppDb, method: string, path: string, body?: unknown) {
  let text = "";
  let raw: Buffer = Buffer.alloc(0);
  const headers: Record<string, string> = {};
  const res = {
    statusCode: 0,
    headersSent: false,
    writableEnded: false,
    req: { headers: {} },
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    end(data?: string | Buffer) {
      raw = Buffer.isBuffer(data) ? data : Buffer.from(String(data || ""));
      text = raw.toString("utf8");
      res.headersSent = true;
      res.writableEnded = true;
    },
  };
  const url = new URL(`http://127.0.0.1${path}`);
  const req = {
    method,
    headers: { "content-type": "application/json" },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify(body ?? {}));
    },
    on() {
      return req;
    },
  };
  await dispatch(ROUTES, { req: req as unknown as IncomingMessage, res: res as unknown as ServerResponse, url, path: url.pathname, db });
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.statusCode, json, text, headers, raw };
}

/** A tiny Google: OAuth token endpoint + Calendar v3 (calendars, events). */
export function fakeGoogle() {
  const g = {
    refreshFails: false,
    /** answer 429 after this many more event writes (-1 = never) */
    throttleAfter: -1,
    revoked: [] as string[],
    calendars: new Map<string, { summary: string; events: Map<string, any> }>(),
    tokenCalls: 0,
    driveFiles: [] as { id: string; name: string; mimeType: string; modifiedTime: string; webViewLink: string }[],
    driveQueries: [] as string[],
    eventQueries: [] as string[],
    /** scope string the token endpoint reports */
    grantScope: "openid email https://www.googleapis.com/auth/calendar.app.created",
    lastAuthCode: "",
  };
  let n = 0;
  const json = (status: number, body: unknown) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const handler = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method || "GET";
    if (url.pathname === "/token") {
      g.tokenCalls++;
      const form = new URLSearchParams(String(init.body));
      if (form.get("grant_type") === "authorization_code") {
        g.lastAuthCode = form.get("code") || "";
        if (!form.get("code_verifier")) return json(400, { error: "invalid_request" });
        const idToken = `x.${Buffer.from(JSON.stringify({ email: "ops@example.com" })).toString("base64url")}.y`;
        return json(200, { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, id_token: idToken, scope: g.grantScope });
      }
      if (g.refreshFails) return json(400, { error: "invalid_grant" });
      return json(200, { access_token: `at-${++n + 1}`, expires_in: 3600 });
    }
    if (url.pathname === "/revoke") {
      g.revoked.push(new URLSearchParams(String(init.body)).get("token") || "");
      return json(200, {});
    }
    if (url.pathname.startsWith("/drive/v3/files")) {
      g.driveQueries.push(url.searchParams.get("q") || "");
      const id = decodeURIComponent(url.pathname.slice("/drive/v3/files".length).replace(/^\//, ""));
      if (id) {
        const f = g.driveFiles.find((x) => x.id === id);
        return f ? json(200, f) : json(404, {});
      }
      const words = [...(url.searchParams.get("q") || "").matchAll(/name contains '((?:[^'\\]|\\.)*)'/g)].map((x) => x[1]!.replace(/\\(.)/g, "$1"));
      return json(200, { files: g.driveFiles.filter((f) => words.every((w) => f.name.includes(w))) });
    }
    if (url.pathname.includes("/events")) g.eventQueries.push(url.search);
    const m = /^\/calendar\/v3\/calendars(?:\/([^/]+))?(?:\/events(?:\/([^/]+))?)?$/.exec(url.pathname);
    if (!m) return json(404, {});
    const calId = m[1] ? decodeURIComponent(m[1]) : null;
    const isEvents = url.pathname.includes("/events");
    if (!calId && method === "POST") {
      const id = `cal${g.calendars.size + 1}@group.calendar.google.com`;
      g.calendars.set(id, { summary: JSON.parse(String(init.body)).summary, events: new Map() });
      return json(200, { id });
    }
    const cal = calId ? g.calendars.get(calId) : undefined;
    if (!cal) return json(404, { error: { code: 404 } });
    if (!isEvents) return json(200, { id: calId, summary: cal.summary });
    const evId = m[2];
    const now = new Date().toISOString();
    if (method !== "GET" && g.throttleAfter >= 0) {
      if (g.throttleAfter === 0) return json(429, { error: { errors: [{ reason: "rateLimitExceeded" }] } });
      g.throttleAfter--;
    }
    if (!evId && method === "POST") {
      const body = JSON.parse(String(init.body));
      if (cal.events.has(body.id)) return json(409, { error: { code: 409 } });
      cal.events.set(body.id, { ...body, updated: now });
      return json(200, body);
    }
    if (!evId && method === "GET") {
      const min = url.searchParams.get("updatedMin") || "";
      const kind = (url.searchParams.get("privateExtendedProperty") || "").split("=")[1];
      const items = [...cal.events.values()].filter(
        (e) => e.updated >= min && (!kind || e.extendedProperties?.private?.wuliuKind === kind),
      );
      return json(200, { items });
    }
    const ev = cal.events.get(evId!);
    if (method === "PUT") {
      if (!ev) return json(404, {});
      cal.events.set(evId!, { ...JSON.parse(String(init.body)), id: evId, updated: now });
      return json(200, {});
    }
    if (method === "DELETE") {
      if (!ev) return json(410, {});
      cal.events.delete(evId!);
      return json(204, null);
    }
    return json(405, {});
  };
  return { g, handler };
}

