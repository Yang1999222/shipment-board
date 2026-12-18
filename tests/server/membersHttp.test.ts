/**
 * 成员 over HTTP (v1.7.0): an admin adds a member, the member logs in with
 * their own name and password, and what they do is recorded under their name.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestServer, type TestServer } from "./helpers/testServer.ts";

const TOKEN = "members-http-access-password";

describe("成员 over HTTP", () => {
  let server: TestServer | null = null;
  let base = "";

  beforeAll(async () => {
    server = await startTestServer({
      name: "members",
      portBase: 43800,
      timeoutMs: 25_000,
      env: { BOARD_API_TOKEN: TOKEN },
    });
    base = server.base;
  }, 30_000);
  afterAll(async () => {
    await server?.stop();
  }, 15_000);

  async function hit(path: string, init: RequestInit & { json?: unknown; cookie?: string; admin?: boolean } = {}) {
    const headers: Record<string, string> = {};
    if (init.json !== undefined) headers["Content-Type"] = "application/json";
    if (init.cookie) headers.cookie = init.cookie;
    if (init.admin) headers["X-Board-Token"] = TOKEN;
    const res = await fetch(`${base}${path}`, {
      method: init.method || (init.json !== undefined ? "POST" : "GET"),
      headers,
      body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { status: res.status, body, setCookie: res.headers.get("set-cookie") || "" };
  }

  const cookieOf = (setCookie: string) => setCookie.split(";")[0]!;

  it("admin adds a member, who logs in and is recorded by name", async () => {
    const added = await hit("/api/members", { admin: true, json: { name: "Mia", password: "mia-pass-01" } });
    expect(added.status).toBe(201);
    const id = added.body.member.id as string;
    expect(added.body.member).not.toHaveProperty("passwordHash");

    const wrong = await hit("/api/session", { json: { name: "Mia", password: "mia-pass-02" } });
    expect(wrong.status).toBe(401);
    expect(wrong.setCookie).toBe("");

    const login = await hit("/api/session", { json: { name: "mia", password: "mia-pass-01", remember: true } });
    expect(login.status).toBe(200);
    expect(login.setCookie).toMatch(/board_session=\d{13}\.[^.]+\.m[0-9a-f]{32}_\d+\./);
    expect(login.setCookie).toMatch(/HttpOnly/);
    const cookie = cookieOf(login.setCookie);

    const session = await hit("/api/session", { cookie });
    expect(session.body).toMatchObject({ loggedIn: true, user: { kind: "member", name: "Mia", role: "member" } });
    expect((await hit("/api/me", { cookie })).body.user).toMatchObject({ kind: "member", id, name: "Mia" });

    // A plain member cannot manage members.
    expect((await hit("/api/members", { cookie })).status).toBe(403);
    expect((await hit("/api/members", { cookie, json: { name: "X", password: "xxxxxxxx" } })).status).toBe(403);

    // What she does is recorded as her, shown under her current name.
    const task = await hit("/api/tasks", { cookie, json: { title: "Acme 测试待办" } });
    expect(task.status).toBe(201);
    const renamed = await hit("/api/me", { cookie, method: "PATCH", json: { name: "Mia Chen" } });
    expect(renamed.status).toBe(200);
    const audits = (await hit("/api/audit?limit=20", { admin: true })).body.audits as Array<Record<string, string>>;
    const mine = audits.filter((a) => a.actor === `member:${id}`);
    expect(mine.length).toBeGreaterThanOrEqual(2);
    expect(mine.every((a) => a.actorName === "Mia Chen")).toBe(true);
    expect(audits.find((a) => a.action === "member.create")?.actorName).toBe("管理员");

    // Wrong current password is a 400, not a 401 (which the page reads as "logged out").
    const bad = await hit("/api/me/password", { cookie, method: "PUT", json: { current: "nope-nope", next: "mia-pass-02" } });
    expect(bad.status).toBe(400);

    // Disabled: her session stops working at once, and she cannot log in.
    expect((await hit(`/api/members/${id}`, { admin: true, method: "PATCH", json: { disabled: true } })).status).toBe(200);
    expect((await hit("/api/orders", { cookie })).status).toBe(401);
    expect((await hit("/api/session", { json: { name: "Mia Chen", password: "mia-pass-01" } })).status).toBe(401);

    // Enabled again and given a new password: the old cookie stays logged out.
    await hit(`/api/members/${id}`, { admin: true, method: "PATCH", json: { disabled: false, password: "mia-pass-03" } });
    expect((await hit("/api/orders", { cookie })).status).toBe(401);
    const again = await hit("/api/session", { json: { name: "Mia Chen", password: "mia-pass-03" } });
    expect(again.status).toBe(200);
    expect((await hit("/api/orders", { cookie: cookieOf(again.setCookie) })).status).toBe(200);
  });

  it("a member made 管理员 can manage members; the access password still logs in as 管理员", async () => {
    const lead = await hit("/api/members", { admin: true, json: { name: "Lead", password: "lead-pass-1", role: "admin" } });
    expect(lead.status).toBe(201);
    const login = await hit("/api/session", { json: { name: "Lead", password: "lead-pass-1" } });
    const cookie = cookieOf(login.setCookie);
    expect((await hit("/api/members", { cookie })).body.members.length).toBeGreaterThanOrEqual(2);

    const admin = await hit("/api/session", { json: { password: TOKEN } });
    expect(admin.status).toBe(200);
    const who = await hit("/api/session", { cookie: cookieOf(admin.setCookie) });
    expect(who.body.user).toEqual({ kind: "admin", name: "管理员", role: "admin" });
    expect((await hit("/api/me", { admin: true, method: "PATCH", json: { name: "x" } })).status).toBe(400);
  });
});

describe("成员 without an access password", () => {
  let server: TestServer | null = null;
  beforeAll(async () => {
    server = await startTestServer({ name: "members-local", portBase: 43880, timeoutMs: 25_000, env: {} });
  }, 30_000);
  afterAll(async () => {
    await server?.stop();
  }, 15_000);

  it("cannot add members; this computer is 本机", async () => {
    const res = await fetch(`${server!.base}/api/members`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Mia", password: "mia-pass-01" }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("members_need_password");
    const me = (await (await fetch(`${server!.base}/api/me`)).json()) as { user: unknown };
    expect(me.user).toEqual({ kind: "local", name: "本机", role: "admin" });
  });
});
