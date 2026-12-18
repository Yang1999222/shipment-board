/**
 * Live HTTP: 物流供应商 settings API. Secrets go in and never come back out
 * (responses, catalog, audit log); input is validated; manual choice applies
 * to real queries.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { startTestServer, type TestServer } from "./helpers/testServer.ts";
const SECRET = "SECRET-af-7c1e9d";

describe("provider settings API over HTTP", () => {
  let server: TestServer | null = null;
  let base = "";
  let settingsFile = "";

  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? headers : { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* keep {} */
    }
    return { status: res.status, text, json };
  }

  beforeAll(async () => {
    const env: Record<string, string | undefined> = { TRACK_PROVIDER: "auto" };
    for (const k of ["TRACKINGMORE_API_KEY", "AFTERSHIP_API_KEY", "SHIP24_API_KEY", "KUAIDI100_KEY", "KDNIAO_API_KEY", "SF_CHECK_WORD"]) {
      env[k] = undefined;
    }
    server = await startTestServer({ name: "prov-http", portBase: 43400, env });
    base = server.base;
    settingsFile = join(server.home, "provider-settings.json");
  }, 90_000);

  afterAll(async () => {
    await server?.stop();
  }, 15_000);

  it("catalog lists 8 providers in 4 categories, default is mock via .env rule", async () => {
    const r = await call("GET", "/api/track/providers/catalog");
    expect(r.status).toBe(200);
    expect((r.json.providers as unknown[]).length).toBe(8);
    expect((r.json.categories as { id: string }[]).map((c) => c.id)).toEqual(["international", "domestic", "carrier", "demo"]);
    expect(r.json).toMatchObject({ active: "mock", manual: false });
  });

  it("a saved secret never comes back: save response, catalog, audit log", async () => {
    const saved = await call("PUT", "/api/track/providers/aftership/credentials", { values: { apiKey: SECRET } });
    expect(saved.status).toBe(200);
    expect(saved.text).not.toContain(SECRET);
    const catalog = await call("GET", "/api/track/providers/catalog");
    expect(catalog.text).not.toContain(SECRET);
    const as = (catalog.json.providers as { id: string; configured: boolean; fields: { configured: boolean; source: string }[] }[]).find((p) => p.id === "aftership")!;
    expect(as.configured).toBe(true);
    expect(as.fields[0]).toMatchObject({ configured: true, source: "settings" });
    const audit = await call("GET", "/api/audit?limit=20");
    expect(audit.text).toContain("provider.credentials");
    expect(audit.text).not.toContain(SECRET);
    // Kept server-side only, owner-readable, and (v2.66.5) encrypted on disk.
    expect(readFileSync(settingsFile, "utf8")).not.toContain(SECRET);
    expect(readFileSync(settingsFile, "utf8")).toContain('"v": 1');
    if (process.platform !== "win32") expect(statSync(settingsFile).mode & 0o777).toBe(0o600);
  });

  it.each([
    ["unknown field", { values: { nope: "x" } }],
    ["non-string value", { values: { apiKey: 123 } }],
    ["values is an array", { values: ["x"] }],
    ["too long", { values: { apiKey: "x".repeat(600) } }],
    ["control character", { values: { apiKey: "abc\u0000def" } }],
    ["unknown field in clear", { values: {}, clear: ["nope"] }],
  ])("rejects %s with 400", async (_label, body) => {
    const r = await call("PUT", "/api/track/providers/aftership/credentials", body);
    expect(r.status).toBe(400);
  });

  it("select field only takes listed options", async () => {
    const bad = await call("PUT", "/api/track/providers/kdniao/credentials", { values: { requestType: "9999" } });
    expect(bad.status).toBe(400);
    const ok = await call("PUT", "/api/track/providers/kdniao/credentials", { values: { requestType: "8001" } });
    expect(ok.status).toBe(200);
  });

  it("unknown provider → 404 on every endpoint", async () => {
    expect((await call("PUT", "/api/track/providers/nope/credentials", { values: {} })).status).toBe(404);
    expect((await call("DELETE", "/api/track/providers/nope/credentials")).status).toBe(404);
    expect((await call("POST", "/api/track/providers/nope/test", {})).status).toBe(404);
    expect((await call("PUT", "/api/track/providers/active", { provider: "nope" })).status).toBe(404);
    expect((await call("PUT", "/api/track/providers/active", { provider: 3 })).status).toBe(400);
  });

  it("cross-site writes are refused like every other write", async () => {
    const r = await call("PUT", "/api/track/providers/active", { provider: "mock" }, { Origin: "https://evil.example" });
    expect(r.status).toBe(403);
    // A "simple" cross-site form/text POST cannot set JSON: refused before the handler.
    const t = await fetch(`${base}/api/track/providers/aftership/credentials`, {
      method: "PUT",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ values: { apiKey: "from-evil" } }),
    });
    expect(t.status).toBe(415);
    expect(readFileSync(settingsFile, "utf8")).not.toContain("from-evil");
  });

  it("manual choice applies to real queries; missing key → clear error, no fake data", async () => {
    await call("DELETE", "/api/track/providers/aftership/credentials");
    const sel = await call("PUT", "/api/track/providers/active", { provider: "aftership" });
    expect(sel.json).toMatchObject({ active: "aftership", manual: true });
    const q = await call("GET", "/api/track?no=1Z999AA10123456784");
    expect(q.json.ok).toBe(false);
    expect(String(q.json.message)).toMatch(/未配置密钥/);
    expect(q.json.source).toBe("aftership");
    const back = await call("PUT", "/api/track/providers/active", { provider: null });
    expect(back.json).toMatchObject({ active: "mock", manual: false });
  });

  it("测试连接 with nothing filled says what is missing (no network)", async () => {
    const r = await call("POST", "/api/track/providers/sfexpress/test", { values: {} });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: false, verdict: "missing" });
    const mock = await call("POST", "/api/track/providers/mock/test", {});
    expect(mock.json).toMatchObject({ ok: true });
  });
});
