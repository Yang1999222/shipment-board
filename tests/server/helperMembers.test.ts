/**
 * v3.1 帮手账号：库里的三列怎么换算、退回旧版时进不来、改角色和停用后旧登录立刻按新的算、真实 HTTP 登录。
 */
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IncomingMessage } from "node:http";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { COST_KEYS, PROFIT_KEYS } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, boardMembers } from "../../server/db/schema.ts";
import { resolveIdentity, runAs } from "../../server/identity.ts";
import { cachedMember, setCachedMembers } from "../../server/memberCache.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { accessColumns, createMember, listMembers, memberAccess, refreshMemberCache, updateMember, verifyMemberLogin } from "../../server/services/members.ts";
import { issueSession, SESSION_COOKIE, verifySession } from "../../server/sessionCookie.ts";
import { call } from "./googleFake.ts";
import { startTestServer, type TestServer } from "./helpers/testServer.ts";

const SECRET = "helper-tests-access-password";

describe("三列换算", () => {
  it("读：成员看 disabled，帮手看 helper_active，认不出的角色当停用的帮手", () => {
    const read = (role: string, disabled: boolean, helperActive: boolean) => memberAccess({ role, disabled, helperActive });
    expect(read("member", false, false)).toEqual({ role: "member", active: true });
    expect(read("member", true, true)).toEqual({ role: "member", active: false });
    expect(read("admin", false, false)).toEqual({ role: "admin", active: true });
    expect(read("helper", true, true)).toEqual({ role: "helper", active: true });
    expect(read("helper", true, false)).toEqual({ role: "helper", active: false });
    expect(read("helper", false, false)).toEqual({ role: "helper", active: false });
    expect(read("owner", false, true)).toEqual({ role: "helper", active: false });
  });

  it("写了再读还是原来的；帮手的 disabled 永远是 true", () => {
    for (const role of ["admin", "member", "helper"] as const) {
      for (const active of [true, false]) {
        const cols = accessColumns(role, active);
        expect(memberAccess(cols)).toEqual({ role, active });
        expect(cols.disabled).toBe(role === "helper" || !active);
      }
    }
  });
});

describe("帮手账号", () => {
  let db: AppDb;
  let client: PGlite;
  let n = 0;

  beforeAll(async () => {
    ({ db, client } = await createMemoryDb());
    await applyMigrations(db);
    await refreshMemberCache(db);
  });
  afterAll(() => client.close());

  const PASSWORD = "helper-pass-01";
  const add = (role: "admin" | "member" | "helper") => createMember(db, { name: `DEMO 账号 ${++n}`, password: PASSWORD, role }, "admin");
  const row = async (id: string) => (await db.select().from(boardMembers).where(eq(boardMembers.id, id)))[0]!;
  /** v3.0.x 的登录判断：密码对 && !disabled，角色不是 admin 就当 member。直接查库，不经过新代码。 */
  const oldVersionLetsIn = async (id: string) => {
    const r = (await db.execute(sql`SELECT disabled FROM board_members WHERE id = ${id}`)) as unknown as { rows: { disabled: boolean }[] };
    return !r.rows[0]!.disabled;
  };
  const canLogIn = async (id: string) => Boolean(await verifyMemberLogin(db, (await row(id)).name, PASSWORD));
  const cookieFor = (id: string) => issueSession(SECRET, false, Date.now(), { id, passwordVersion: cachedMember(id)!.passwordVersion }).value;
  async function whoIs(cookie: string) {
    const prev = process.env.BOARD_API_TOKEN;
    process.env.BOARD_API_TOKEN = SECRET;
    try {
      return resolveIdentity({ headers: { cookie: `${SESSION_COOKIE}=${cookie}` }, socket: {} } as unknown as IncomingMessage).role;
    } finally {
      if (prev === undefined) delete process.env.BOARD_API_TOKEN;
      else process.env.BOARD_API_TOKEN = prev;
    }
  }

  it("新建的帮手：接口上是「启用」，新版能登录，旧版进不来", async () => {
    const h = await add("helper");
    expect(h).toMatchObject({ role: "helper", disabled: false });
    expect(await row(h.id)).toMatchObject({ role: "helper", disabled: true, helperActive: true });
    expect((await verifyMemberLogin(db, h.name, PASSWORD))?.role).toBe("helper");
    expect(await oldVersionLetsIn(h.id)).toBe(false);
    expect((await listMembers(db)).find((m) => m.id === h.id)).toMatchObject({ role: "helper", disabled: false });
  });

  it("停用、启用、重设密码：角色不变，旧版始终进不来", async () => {
    const h = await add("helper");
    const cookie = cookieFor(h.id);
    expect(await whoIs(cookie)).toBe("helper");

    expect(await updateMember(db, h.id, { disabled: true }, "admin")).toMatchObject({ role: "helper", disabled: true });
    expect(await row(h.id)).toMatchObject({ role: "helper", disabled: true, helperActive: false });
    expect([verifySession(cookie, SECRET), await whoIs(cookie), await canLogIn(h.id)]).toEqual([false, "none", false]);

    expect(await updateMember(db, h.id, { disabled: false }, "admin")).toMatchObject({ role: "helper", disabled: false });
    expect([await whoIs(cookie), await canLogIn(h.id), await oldVersionLetsIn(h.id)]).toEqual(["helper", true, false]);

    // 自己改名字、改密码不动角色
    await updateMember(db, h.id, { name: `${h.name} 改`, password: "helper-pass-02" }, `member:${h.id}`);
    expect(await row(h.id)).toMatchObject({ role: "helper", disabled: true, helperActive: true });
    expect(verifySession(cookie, SECRET)).toBe(false);
  });

  it("角色互转：启用状态跟着走，旧登录马上按新角色算", async () => {
    const m = await add("member");
    const cookie = cookieFor(m.id);
    expect(await whoIs(cookie)).toBe("member");
    for (const [role, oldIn] of [["helper", false], ["member", true], ["helper", false], ["admin", true], ["helper", false]] as const) {
      expect(await updateMember(db, m.id, { role }, "admin")).toMatchObject({ role, disabled: false });
      expect([await whoIs(cookie), await canLogIn(m.id), await oldVersionLetsIn(m.id)]).toEqual([role, true, oldIn]);
    }
    const said = (await db.select().from(auditLogs).where(eq(auditLogs.objectId, m.id))).map((a) => a.summary).join("\n");
    expect(said).toContain("设为帮手");
    expect(said).not.toMatch(/启用|停用/);
  });

  it("停用的成员转成帮手还是停用，转回来也是；一次同时改角色和启用也对", async () => {
    const m = await add("member");
    await updateMember(db, m.id, { disabled: true }, "admin");
    expect(await updateMember(db, m.id, { role: "helper" }, "admin")).toMatchObject({ role: "helper", disabled: true });
    expect(await canLogIn(m.id)).toBe(false);
    expect(await updateMember(db, m.id, { role: "member" }, "admin")).toMatchObject({ role: "member", disabled: true });
    expect(await updateMember(db, m.id, { role: "helper", disabled: false }, "admin")).toMatchObject({ role: "helper", disabled: false });
    expect(await row(m.id)).toMatchObject({ role: "helper", disabled: true, helperActive: true });
  });

  it("一个改成帮手、一个同时点启用：不会写出「旧版能进」的组合", async () => {
    const m = await add("member");
    await updateMember(db, m.id, { disabled: true }, "admin");
    await Promise.all([updateMember(db, m.id, { role: "helper" }, "admin"), updateMember(db, m.id, { disabled: false }, "admin")]);
    expect(await row(m.id)).toMatchObject({ role: "helper", disabled: true, helperActive: true });
  });

  it("认不出的角色（更新的版本写的）不能登录；管理员点启用后按帮手算", async () => {
    const m = await add("member");
    const cookie = cookieFor(m.id);
    await db.execute(sql`UPDATE board_members SET role = 'owner', helper_active = true WHERE id = ${m.id}`);
    await refreshMemberCache(db);
    expect([await whoIs(cookie), await canLogIn(m.id)]).toEqual(["none", false]);
    expect((await listMembers(db)).find((x) => x.id === m.id)).toMatchObject({ role: "helper", disabled: true });
    await updateMember(db, m.id, { disabled: false }, "admin");
    expect(await whoIs(cookie)).toBe("helper");
    expect(await oldVersionLetsIn(m.id)).toBe(false);
  });

  it("退回旧版时在那边点了启用，再升级回来会改回去，免得下次退回又进得来", async () => {
    const h = await add("helper");
    await db.execute(sql`UPDATE board_members SET disabled = false WHERE id = ${h.id}`);
    expect(await oldVersionLetsIn(h.id)).toBe(true);
    await refreshMemberCache(db);
    expect(await oldVersionLetsIn(h.id)).toBe(false);
    expect(cachedMember(h.id)).toMatchObject({ role: "helper", disabled: false });
  });

  it("帮手不能给自己改角色、不能管成员", async () => {
    const h = await add("helper");
    const who = { kind: "member" as const, id: h.id, name: h.name, role: "helper" as const };
    const patch = await runAs(who, () => call(db, "PATCH", "/api/me", { name: "DEMO 新名字", role: "admin", disabled: false }));
    expect(patch.json.user).toMatchObject({ name: "DEMO 新名字", role: "helper" });
    expect((await runAs(who, () => call(db, "PATCH", `/api/members/${h.id}`, { role: "admin" }))).status).toBe(403);
    expect(await row(h.id)).toMatchObject({ role: "helper", disabled: true });
  });

  it("恢复模式没有成员缓存，帮手的登录不算数", async () => {
    const h = await add("helper");
    const cookie = cookieFor(h.id);
    setCachedMembers([]);
    expect(await whoIs(cookie)).toBe("none");
    await refreshMemberCache(db);
    expect(await whoIs(cookie)).toBe("helper");
  });

  it("台账备份不带成员账号；还原进新库时不会多出账号，那边原有的帮手也不变", async () => {
    const h = await add("helper");
    const backup = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    expect(Object.keys(backup).filter((k) => /member/i.test(k))).toEqual([]);
    expect(JSON.stringify(backup)).not.toContain((await row(h.id)).passwordHash);

    const fresh = await createMemoryDb();
    try {
      await applyMigrations(fresh.db);
      await fresh.db.insert(boardMembers).values({ name: "DEMO 新库帮手", nameKey: "demo 新库帮手", passwordHash: "x", ...accessColumns("helper", true) });
      await importLedgerBackup(fresh.db, backup);
      const rows = await fresh.db.select().from(boardMembers);
      expect(rows.map((r) => [r.name, r.role, r.disabled, r.helperActive])).toEqual([["DEMO 新库帮手", "helper", true, true]]);
    } finally {
      await fresh.client.close();
    }
  });
});

describe("帮手 over HTTP", () => {
  let server: TestServer | null = null;
  beforeAll(async () => {
    server = await startTestServer({ name: "helper", env: { BOARD_API_TOKEN: SECRET, API_ALLOWED_HOSTS: "board.example.test" } });
  });
  afterAll(async () => {
    await server?.stop();
  }, 15_000);

  async function hit(path: string, init: { method?: string; json?: unknown; cookie?: string; admin?: boolean } = {}) {
    const headers: Record<string, string> = {};
    if (init.json !== undefined) headers["Content-Type"] = "application/json";
    if (init.cookie) headers.cookie = init.cookie;
    if (init.admin) headers["X-Board-Token"] = SECRET;
    const res = await fetch(`${server!.base}${path}`, { method: init.method || (init.json !== undefined ? "POST" : "GET"), headers, body: init.json !== undefined ? JSON.stringify(init.json) : undefined });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any>, cookie: (res.headers.get("set-cookie") || "").split(";")[0]! };
  }

  it("登录 → 只能用自己的接口 → 改成成员能看 → 改回来又不能 → 停用马上退出", async () => {
    const order = await hit("/api/orders", { admin: true, json: { platform: "Amazon.co.jp", orderNo: "DEMO-HTTP-1", currency: "CNY", amount: "48261.93", remark: "进价 48261.93", items: [{ name: "DEMO 杯子", quantity: 1, unitPrice: "48261.93" }] } });
    expect(order.status).toBe(201);
    const added = await hit("/api/members", { admin: true, json: { name: "DEMO 帮手", password: "helper-pass-01", role: "helper" } });
    expect([added.status, added.body.member.role, added.body.member.disabled]).toEqual([201, "helper", false]);
    const id = added.body.member.id as string;

    const login = await hit("/api/session", { json: { name: "demo 帮手", password: "helper-pass-01" } });
    expect([login.status, login.body.user]).toEqual([200, { kind: "member", name: "DEMO 帮手", role: "helper" }]);
    const cookie = login.cookie;
    expect((await hit("/api/session", { cookie })).body).toMatchObject({ loggedIn: true, user: { role: "helper" } });
    expect((await hit("/api/me", { cookie })).body.user).toMatchObject({ id, role: "helper" });

    // 老板先读过（缓存里有带金额的），帮手还是看不到
    expect((await hit("/api/stock?status=all", { admin: true })).body.units[0].cost.total).toBe("48261.93");
    const stock = await hit("/api/stock?status=all", { cookie });
    expect([stock.status, stock.body.total]).toEqual([200, 1]);
    const text = JSON.stringify(stock.body);
    expect(text).not.toContain("48261");
    for (const key of [...COST_KEYS, ...PROFIT_KEYS]) expect(text).not.toContain(`"${key}"`);

    expect((await hit("/api/orders?view=board", { admin: true })).status).toBe(200);
    for (const path of ["/api/orders?view=board", `/api/orders/${order.body.order?.id ?? "x"}`, "/api/ledger/export", "/api/settings", "/api/tasks", "/api/google/callback?code=x&state=y", "/api/recovery", "/api/backups"]) {
      const got = await hit(path, { cookie });
      expect([path, [403, 404].includes(got.status)]).toEqual([path, true]);
      expect(JSON.stringify(got.body)).not.toContain("48261");
    }
    expect((await hit("/api/orders?view=board", { cookie })).body).toMatchObject({ ok: false, code: "helper_forbidden" });
    expect((await hit("/api/track/webhook", { cookie, json: {} })).status).toBe(403);

    // 同一个登录，角色一改马上按新的算
    const setRole = (json: unknown) => hit(`/api/members/${id}`, { admin: true, method: "PATCH", json });
    expect((await setRole({ role: "member" })).body.member).toMatchObject({ role: "member", disabled: false });
    expect((await hit("/api/orders?view=board", { cookie })).status).toBe(200);
    expect((await setRole({ role: "helper" })).body.member).toMatchObject({ role: "helper", disabled: false });
    expect((await hit("/api/orders?view=board", { cookie })).status).toBe(403);

    expect((await setRole({ disabled: true })).body.member).toMatchObject({ role: "helper", disabled: true });
    expect((await hit("/api/stock", { cookie })).status).toBe(401);
    expect((await hit("/api/session", { cookie })).body).toMatchObject({ loggedIn: false, user: null });
    expect((await hit("/api/session", { json: { name: "DEMO 帮手", password: "helper-pass-01" } })).status).toBe(401);
  });

  it("帮手从代理（外网）进来：权限和在家里一样，冒充不了老板；Cookie 只走 https", async () => {
    expect((await hit("/api/members", { admin: true, json: { name: "DEMO 外网帮手", password: "helper-pass-01", role: "helper" } })).status).toBe(201);
    expect((await hit("/api/tasks", { admin: true, json: { title: "DEMO 老板的待办" } })).status).toBe(201);
    /** 像本机代理那样转来：地址是外面的域名，带来访地址和协议。 */
    const via = (path: string, o: { json?: unknown; cookie?: string; proto?: string; more?: Record<string, string> } = {}) =>
      new Promise<{ status: number; text: string; cookie: string }>((done, fail) => {
        const u = new URL(server!.base);
        const headers = { host: "board.example.test", "x-forwarded-for": "203.0.113.9", "x-forwarded-proto": o.proto ?? "https", ...(o.json ? { "content-type": "application/json", origin: "https://board.example.test" } : {}), ...(o.cookie ? { cookie: o.cookie } : {}), ...o.more };
        const r = request({ host: u.hostname, port: u.port, path, method: o.json ? "POST" : "GET", headers }, (res) => {
          let text = "";
          res.on("data", (b) => (text += b)).on("end", () => done({ status: res.statusCode!, text, cookie: String(res.headers["set-cookie"] ?? "") }));
        });
        r.on("error", fail).end(o.json ? JSON.stringify(o.json) : undefined);
      });
    const json = { name: "DEMO 外网帮手", password: "helper-pass-01" };
    expect((await via("/api/session", { json, proto: "http" })).status).toBe(403);
    const login = await via("/api/session", { json });
    expect([login.status, /secure/i.test(login.cookie)]).toEqual([200, true]);
    const cookie = login.cookie.split(";")[0]!;
    expect((await via("/api/stock", { cookie })).status).toBe(200);
    for (const more of [{}, { "x-forwarded-for": "127.0.0.1" }, { "x-real-ip": "127.0.0.1", forwarded: "for=127.0.0.1" }] as Record<string, string>[]) {
      for (const path of ["/api/tasks", "/api/task-links", "/api/task-sync/status", "/api/ledger/export", "/api/orders?view=board", "/api/settings"]) {
        const got = await via(path, { cookie, more });
        expect([path, got.status, got.text.includes("DEMO 老板的待办")]).toEqual([path, 403, false]);
      }
    }
    expect((await via("/api/tasks")).status).toBe(401);
  });
});
