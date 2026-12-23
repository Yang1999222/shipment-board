/**
 * 多个邮箱的验收（v3.4.0）：从需求写，不看实现。真的起看板服务，连本机的假 IMAP（真 TLS、真命令）。
 *
 * 需求：每个邮箱各自登录、各自记读到哪、各自暂停和报错；一个出错不影响别的；同一封邮件或同一个订单从两个邮箱
 * 进来只记一单；授权码不回传；原来的单邮箱设置自动变成第一个，退回旧版本时它还在。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { AppDb } from "../server/db/client.ts";
import { applyMigrations } from "../server/db/migrate.ts";
import { mailCheckpoints, sourceRecords } from "../server/db/schema.ts";
import { buildDedupeKey } from "../src/domain/mergeKey.ts";
import { open as openBox, seal } from "../scripts/lib/secretBox.mjs";
import { putMail, shippedMail, startFakeImap } from "./helpers/fakeImap.ts";
import { freePort, startTestServer, stopProcessTree, type TestServer } from "./server/helpers/testServer.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Imap = Awaited<ReturnType<typeof startFakeImap>>;

const ADMIN = "acceptance-admin-password";
/** 用过的授权码和邮箱地址，最后统一查有没有漏出来 */
const secrets = new Map<string, string>();
const said: string[] = [];
let dir: string;
let imap: Imap;
let n = 0;

/** 一个假邮箱账号；授权码都不一样。 */
function account(server = imap) {
  const user = `demo-box-${++n}@example.com`;
  const pass = `demoAuthCode${n}xyz`;
  secrets.set(pass, user);
  return { user, pass, box: server.add(user, pass), port: server.port };
}
type Account = ReturnType<typeof account>;

const boardEnv = (more: Record<string, string | undefined> = {}) => ({
  BOARD_API_TOKEN: ADMIN,
  NODE_EXTRA_CA_CERTS: join(dir, "ca.pem"),
  MAIL_ALLOW_PRIVATE_HOST: "1",
  API_RATE_MAX_MAIL_SYNC: "1000",
  API_RATE_MAX_MAIL_TEST: "1000",
  API_RATE_MAX_MAIL_COUNT: "1000",
  MAIL_PROVIDER: "", MAIL_USER: "", MAIL_AUTH_CODE: "", MAIL_IMAP_HOST: "", MAIL_IMAP_PORT: "",
  ...more,
});

/** 对着一个看板说话。接口地址都集中在这里，改了只改这一处。 */
function board(server: () => TestServer) {
  async function call(method: string, path: string, body?: unknown, as: { cookie?: string } = {}) {
    const res = await fetch(server().base + path, {
      method,
      // 每次新开连接：复用的空闲连接碰上服务端 5 秒后关掉，会报 ECONNRESET（机器忙时）
      headers: { connection: "close", ...(body === undefined ? {} : { "content-type": "application/json" }), ...(as.cookie ? { cookie: as.cookie } : { "X-Board-Token": ADMIN }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    said.push(`${method} ${path} → ${res.status} ${text}`);
    let json: Any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* 不是 JSON */
    }
    return { status: res.status, json, text, cookie: (res.headers.get("set-cookie") || "").split(";")[0]! };
  }
  const inputOf = (a: Account, more: object = {}) => ({ provider: "custom", user: a.user, host: "127.0.0.1", port: a.port, authCode: a.pass, ...more });
  const boxes = async (): Promise<Any[]> => (await call("GET", "/api/settings/mail")).json.mailboxes;
  const idOf = async (user: string): Promise<string> => {
    const hit = (await boxes()).find((b) => b.user === user);
    expect(hit?.id, `列表里要有 ${user}，并且带编号`).toBeTruthy();
    return hit.id;
  };
  return {
    call,
    boxes,
    idOf,
    inputOf,
    async add(a: Account, more: object = {}) {
      const r = await call("PUT", "/api/settings/mail", inputOf(a, more));
      expect([r.status < 300, r.text], `加邮箱 ${a.user}`).toEqual([true, r.text]);
      return idOf(a.user);
    },
    edit: (id: string, body: object) => call("PUT", "/api/settings/mail", { ...body, id }),
    enable: (id: string, enabled: boolean) => call("PUT", "/api/settings/mail/enabled", { id, enabled }),
    clearCode: (id: string) => call("DELETE", `/api/settings/mail/auth?id=${id}`),
    remove: (id: string) => call("DELETE", `/api/settings/mail?id=${id}`),
    /** 手动拉取；auto() 是定时的那种 */
    pull: (body: object = {}) => call("POST", "/api/mail/sync", body),
    auto: () => call("POST", "/api/mail/sync", { mode: "auto" }),
    orders: async (): Promise<string[]> => (await call("GET", "/api/orders")).json.orders.map((o: Any) => o.orderNo),
    sources: async (): Promise<Any[]> => {
      const j = (await call("GET", "/api/mail/sources?limit=200")).json;
      return j.sources ?? j.records ?? j.items;
    },
    /** 这个邮箱自己的状态：设置里的一条，加上状态接口里的一条。 */
    async stateOf(id: string): Promise<string> {
      const st = (await call("GET", "/api/mail/state")).json;
      const all = Object.values(st).filter(Array.isArray).flat() as Any[];
      return JSON.stringify([(await boxes()).find((b) => b.id === id), ...all.filter((x) => x?.id === id || x?.mailboxId === id)]);
    },
  };
}

const times = (list: string[], x: string) => list.filter((y) => y === x).length;
/** 编一个没用过的订单号 */
const orderNo = () => `304-7654321-${String(1000000 + ++n)}`;
const FAILED = /登录失败|连不上|拉取失败|连接失败/;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "wuliu-mail-accept-"));
  imap = await startFakeImap();
  writeFileSync(join(dir, "ca.pem"), imap.cert);
});
afterAll(async () => {
  await imap?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("同时接几个邮箱", () => {
  let server: TestServer;
  const b = board(() => server);
  beforeAll(async () => {
    server = await startTestServer({ name: "mail-multi", env: boardEnv() });
  });
  afterEach(async () => {
    for (const x of await b.boxes()) await b.remove(x.id);
  });
  afterAll(async () => {
    await server?.stop();
  });

  it("1 两个都读到，各自记读到哪，第二次只读新的", async () => {
    const [a, c] = [account(), account()];
    const [o1, o2, o3] = [orderNo(), orderNo(), orderNo()];
    // 一个邮箱信多、一个信少：读到哪要是混着记，信少的那个新来的就漏了
    for (let i = 0; i < 6; i++) putMail(a.box, { id: `a-${n}-${i}`, subject: `DEMO weekly ${i}` });
    putMail(a.box, shippedMail(`a-ship-${n}`, o1, "Acme Kettle"));
    putMail(c.box, shippedMail(`c-ship-${n}`, o2, "Acme Mug"));
    await b.add(a);
    await b.add(c);
    expect((await b.boxes()).map((x) => x.user)).toEqual([a.user, c.user]);
    expect((await b.pull()).status).toBe(200);
    expect(await b.orders()).toEqual(expect.arrayContaining([o1, o2]));
    expect([a.box.fetched, c.box.fetched]).toEqual([[1, 2, 3, 4, 5, 6, 7], [1]]);

    putMail(c.box, shippedMail(`c-new-${n}`, o3, "Acme Plate"));
    expect((await b.pull()).status).toBe(200);
    expect([a.box.fetched.length, c.box.fetched]).toEqual([7, [1, 2]]);
    expect(await b.orders()).toContain(o3);
  });

  it.each([
    ["授权码错", (a: Account) => void (a.box.pass = "changed-on-server"), true],
    ["连不上", null, false],
  ] as const)("2 第一个%s：另一个照常读，只有出错的那个报错", async (_name, breakIt, pauses) => {
    const [bad, good] = [account(), account()];
    const no = orderNo();
    putMail(good.box, shippedMail(`good-${n}`, no, "Acme Lamp"));
    if (!breakIt) bad.port = await freePort();
    const badId = await b.add(bad, breakIt ? {} : { skipTest: true });
    const goodId = await b.add(good);
    breakIt?.(bad);

    await b.auto();
    expect(await b.orders()).toContain(no);
    expect(await b.stateOf(badId)).toMatch(FAILED);
    expect(await b.stateOf(goodId)).not.toMatch(FAILED);

    const no2 = orderNo();
    putMail(good.box, shippedMail(`good2-${n}`, no2, "Acme Lamp 2"));
    const refused = bad.box.refused;
    await b.auto();
    expect(await b.orders()).toContain(no2);
    if (!pauses) return;
    // 授权码错的暂停自动拉取：另一个读成功不能把它的暂停解开，不然会一直去试，邮箱会被锁
    expect([refused, bad.box.refused]).toEqual([1, 1]);
    expect(await b.stateOf(badId), "暂停期间也要看得出是哪个坏了").toMatch(FAILED);
    expect(await b.stateOf(goodId)).not.toMatch(FAILED);
    // 填了新的授权码，自动拉取恢复
    bad.box.pass = "demoAuthCodeFixed9";
    secrets.set(bad.box.pass, bad.user);
    const no3 = orderNo();
    putMail(bad.box, shippedMail(`bad-${n}`, no3, "Acme Fork"));
    expect((await b.edit(badId, b.inputOf(bad, { authCode: bad.box.pass }))).status).toBe(200);
    await b.auto();
    expect(await b.orders()).toContain(no3);
    expect(await b.stateOf(badId)).not.toMatch(FAILED);
  });

  it("2 读到一半断开：另一个照常读；下次接着读，不漏也不重复", async () => {
    const [bad, good] = [account(), account()];
    const nos = [orderNo(), orderNo(), orderNo()];
    nos.forEach((no, i) => putMail(bad.box, shippedMail(`cut-${n}-${i}`, no, `Acme Part ${i}`)));
    const other = orderNo();
    putMail(good.box, shippedMail(`whole-${n}`, other, "Acme Whole"));
    const badId = await b.add(bad);
    const goodId = await b.add(good);
    bad.box.dropAtUid = 2;
    await b.pull();
    expect(await b.orders()).toContain(other);
    expect(await b.stateOf(badId)).toMatch(FAILED);
    expect(await b.stateOf(goodId)).not.toMatch(FAILED);
    bad.box.dropAtUid = null;
    expect((await b.pull()).status).toBe(200);
    const list = await b.orders();
    expect(nos.map((no) => times(list, no))).toEqual([1, 1, 1]);
    expect(await b.stateOf(badId)).not.toMatch(FAILED);
  });

  it("3 同一封邮件、同一个订单从两个邮箱进来，只记一单", async () => {
    const [a, c] = [account(), account()];
    const [same, twice] = [orderNo(), orderNo()];
    const mail = shippedMail(`forwarded-${n}`, same, "Acme Bowl");
    putMail(a.box, mail);
    putMail(c.box, mail);
    // 同一个订单，两封不同的信
    putMail(a.box, shippedMail(`first-${n}`, twice, "Acme Vase"));
    putMail(c.box, shippedMail(`second-${n}`, twice, "Acme Vase"));
    await b.add(a);
    await b.add(c);
    await b.pull();
    const list = await b.orders();
    expect([times(list, same), times(list, twice)]).toEqual([1, 1]);
    expect((await b.sources()).filter((s) => String(s.subject).includes(same))).toHaveLength(1);
  });

  it("3 没有 Message-ID 的信：两个邮箱里各有一封，不能当成同一封丢掉", async () => {
    const [a, c] = [account(), account()];
    const [o1, o2] = [orderNo(), orderNo()];
    putMail(a.box, shippedMail(null, o1, "Acme Chair"));
    putMail(c.box, shippedMail(null, o2, "Acme Table"));
    expect(a.box.mails[0]!.uid).toBe(c.box.mails[0]!.uid);
    await b.add(a);
    await b.add(c);
    await b.pull();
    expect(await b.orders()).toEqual(expect.arrayContaining([o1, o2]));
  });

  it("4 停用的不读，手动和自动都一样；重新启用后补上停用期间的", async () => {
    const [on, off] = [account(), account()];
    const [o1, o2] = [orderNo(), orderNo()];
    putMail(on.box, shippedMail(`on-${n}`, o1, "Acme Pen"));
    putMail(off.box, shippedMail(`off-${n}`, o2, "Acme Ink"));
    await b.add(on);
    const offId = await b.add(off);
    expect((await b.enable(offId, false)).status).toBe(200);
    const logins = off.box.logins;
    await b.pull();
    await b.auto();
    expect([off.box.logins, off.box.fetched]).toEqual([logins, []]);
    expect(await b.orders()).toContain(o1);
    expect((await b.boxes()).find((x) => x.id === offId)).toMatchObject({ user: off.user, hasAuthCode: true, enabled: false });
    expect((await b.enable(offId, true)).status).toBe(200);
    await b.pull();
    expect(await b.orders()).toContain(o2);
  });

  it("4 按日期拉只选一个：另一个不登录、不读，读到哪也不变；编号不对就报错", async () => {
    const [a, c] = [account(), account()];
    const [o1, o2, later] = [orderNo(), orderNo(), orderNo()];
    const aId = await b.add(a);
    await b.add(c);
    putMail(a.box, { id: `seed-a-${n}`, subject: "DEMO seed" });
    putMail(c.box, { id: `seed-c-${n}`, subject: "DEMO seed" });
    await b.pull();
    putMail(a.box, { ...shippedMail(`old-${n}`, o1, "Acme Sofa"), date: new Date(Date.now() - 5 * 86_400_000) });
    putMail(c.box, { ...shippedMail(`oldc-${n}`, o2, "Acme Desk"), date: new Date(Date.now() - 5 * 86_400_000) });
    putMail(a.box, shippedMail(`later-${n}`, later, "Acme Rug"));
    const local = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 16);
    const range = { range: "window", from: local(Date.now() - 6 * 86_400_000), to: local(Date.now() - 4 * 86_400_000) };
    const before = [c.box.logins, c.box.fetched.length];
    expect((await b.pull({ ...range, mailboxId: aId })).status).toBe(200);
    expect(await b.orders()).toContain(o1);
    expect(await b.orders()).not.toContain(o2);
    expect([c.box.logins, c.box.fetched.length]).toEqual(before);
    // 选日期拉不动「读到哪」：两个邮箱新来的信下次都还在
    await b.pull();
    expect(await b.orders()).toEqual(expect.arrayContaining([o2, later]));

    const connected = imap.connections();
    const wrong = await b.pull({ ...range, mailboxId: "00000000-0000-4000-8000-000000000000" });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    expect(imap.connections(), "编号不对时不能变成全部都读").toBe(connected);
  });

  it("8 删掉一个：别的照常读、读到哪不变，已建的订单都在；加回来也不重复", async () => {
    const [gone, stay] = [account(), account()];
    const [o1, o2, o3] = [orderNo(), orderNo(), orderNo()];
    putMail(gone.box, shippedMail(`gone-${n}`, o1, "Acme Clock"));
    putMail(stay.box, shippedMail(`stay-${n}`, o2, "Acme Watch"));
    const goneId = await b.add(gone);
    const stayId = await b.add(stay);
    await b.pull();
    expect((await b.remove(goneId)).status).toBe(200);
    expect((await b.boxes()).map((x) => [x.id, x.hasAuthCode])).toEqual([[stayId, true]]);
    const logins = gone.box.logins;
    putMail(stay.box, shippedMail(`stay2-${n}`, o3, "Acme Strap"));
    expect((await b.pull()).status).toBe(200);
    expect([gone.box.logins, stay.box.fetched]).toEqual([logins, [1, 2]]);
    expect(await b.orders()).toEqual(expect.arrayContaining([o1, o2, o3]));
    expect((await b.remove(goneId)).status).toBe(404);

    await b.add(gone);
    await b.pull();
    expect(times(await b.orders(), o1)).toBe(1);
  });

  it("8 只清一个的授权码：别的授权码还在、照常读", async () => {
    const [a, c] = [account(), account()];
    const no = orderNo();
    putMail(c.box, shippedMail(`keep-${n}`, no, "Acme Bell"));
    const aId = await b.add(a);
    const cId = await b.add(c);
    const logins = a.box.logins;
    expect((await b.clearCode(aId)).status).toBe(200);
    expect((await b.boxes()).map((x) => [x.id, x.hasAuthCode])).toEqual([[aId, false], [cId, true]]);
    await b.pull();
    expect(await b.orders()).toContain(no);
    expect(a.box.logins).toBe(logins);
  });

  it("同一个邮箱不能加两次", async () => {
    const a = account();
    await b.add(a);
    await b.call("PUT", "/api/settings/mail", b.inputOf(a, { user: a.user.toUpperCase() }));
    expect(await b.boxes()).toHaveLength(1);
  });

  it("7 换了服务器没重填授权码：不能把存着的授权码发给新地址，也不能拿别的邮箱的来用", async () => {
    const other = await startFakeImap(imap.pair);
    try {
      const [a, c] = [account(), account()];
      const aId = await b.add(a);
      await b.add(c);
      // 新地址上也认得这个账号：授权码真发过去就会登录成功
      other.add(a.user, a.pass);
      const { authCode: _, ...noCode } = b.inputOf(a, { port: other.port }) as Any;
      expect((await b.edit(aId, noCode)).status).toBe(400);
      expect((await b.call("POST", "/api/settings/mail/test", noCode)).json.ok).toBe(false);
      const { authCode: _c, ...asC } = b.inputOf(a, { user: c.user, port: a.port }) as Any;
      const logins = c.box.refused;
      expect((await b.edit(aId, asC)).status).toBeGreaterThanOrEqual(400);
      expect([other.connections(), c.box.refused]).toEqual([0, logins]);
      expect((await b.boxes()).map((x) => [x.user, x.port])).toEqual([[a.user, a.port], [c.user, c.port]]);
    } finally {
      await other.close();
    }
  });

  it("7 帮手和成员不能看、不能改任何一个邮箱；他们能看的状态里没有完整的邮箱地址", async () => {
    const [a, c] = [account(), account()];
    const aId = await b.add(a);
    await b.add(c);
    await b.pull();
    for (const role of ["helper", "member"]) {
      const who = { name: `DEMO ${role} ${++n}`, password: "acceptance-pass-01" };
      expect((await b.call("POST", "/api/members", { ...who, role })).status).toBe(201);
      const { cookie } = await b.call("POST", "/api/session", who, { cookie: "x=1" });
      const tries: [string, string, unknown?][] = [
        ["GET", "/api/settings/mail"],
        ["POST", "/api/settings/mail/test", b.inputOf(a)],
        ["PUT", "/api/settings/mail", b.inputOf(account())],
        ["PUT", "/api/settings/mail", b.inputOf(a, { id: aId })],
        ["PUT", "/api/settings/mail/enabled", { id: aId, enabled: false }],
        ["DELETE", "/api/settings/mail"],
        ["DELETE", `/api/settings/mail?id=${aId}`],
        ["DELETE", "/api/settings/mail/auth"],
        ["DELETE", `/api/settings/mail/auth?id=${aId}`],
      ];
      for (const [method, path, body] of tries) {
        const r = await b.call(method, path, body, { cookie });
        expect([role, method, path, r.status]).toEqual([role, method, path, 403]);
      }
      for (const path of ["/api/mail/status", "/api/mail/state", "/api/settings"]) {
        const r = await b.call("GET", path, undefined, { cookie });
        expect([role, path, r.text.includes(a.user), r.text.includes(c.user)]).toEqual([role, path, false, false]);
      }
    }
    expect((await b.boxes()).map((x) => [x.user, x.hasAuthCode, x.enabled])).toEqual([[a.user, true, true], [c.user, true, true]]);
  });

  it("6 授权码不出现在接口返回、日志、操作记录、错误信息和设置文件里", async () => {
    const [a, c] = [account(), account()];
    await b.add(a);
    const cId = await b.add(c);
    // 登录被拒时，假服务器会把收到的授权码原样写在回话里
    c.box.pass = "changed-on-server";
    await b.pull();
    await b.auto();
    const typed = "typedButWrongCode77";
    secrets.set(typed, c.user);
    expect((await b.edit(cId, b.inputOf(c, { authCode: typed }))).status).toBe(400);
    await b.call("POST", "/api/settings/mail/test", b.inputOf(c, { authCode: typed }));
    await b.call("POST", "/api/mail/count", { from: "2026-12-01T00:00", to: "2026-12-02T00:00" });
    for (const path of ["/api/audit?limit=200", "/api/mail/state", "/api/mail/status", "/api/settings", "/api/settings/mail", "/api/ledger/export"]) await b.call("GET", path);

    const files = (at: string): string[] => readdirSync(at, { withFileTypes: true }).flatMap((f) => (f.name === "pglite" ? [] : f.isDirectory() ? files(join(at, f.name)) : [join(at, f.name)]));
    const places: [string, string][] = [...said.map((s) => ["接口", s] as [string, string]), ["窗口输出", server.output()], ...files(server.home).map((f) => [f.slice(server.home.length), readFileSync(f, "utf8")] as [string, string])];
    expect(places.length).toBeGreaterThan(100);
    const leaks: string[] = [];
    for (const [code, user] of secrets) {
      const b64 = (s: string) => Buffer.from(s).toString("base64").replace(/=+$/, "");
      for (const form of [code, b64(code), b64(`\0${user}\0${code}`), encodeURIComponent(code)]) {
        for (const [where, text] of places) if (text.includes(form)) leaks.push(`${where}：${text.slice(0, 120)}`);
      }
    }
    expect(leaks).toEqual([]);
  });
});

/** v3.3.0 读设置文件的方法（照抄当时的 sanitize + pageMailbox，不跟着新代码变）。 */
function readAsV330(home: string) {
  const m = JSON.parse(readFileSync(join(home, "app-settings.json"), "utf8")).mailbox;
  if (!m || typeof m !== "object") return null;
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
  const [provider, user, host, port] = [text(m.provider, 20), text(m.user, 200), text(m.host, 200), Number(m.port)];
  if (!provider || !user || !host || !Number.isInteger(port) || port <= 0 || port >= 65536) return null;
  return { provider, user, host, port, authCode: m.auth ? openBox(m.auth, join(home, "secret.key")) : null };
}

describe("5 旧的单邮箱设置", () => {
  it("升级后在列表第一个，授权码能用，接着上次读；用 v3.3.0 再读一次还能用；不同服务商收到同一封只记一次", async () => {
    const [old, extra] = [account(), account()];
    const [seenNo, fresh, both, extraNo] = [orderNo(), orderNo(), orderNo(), orderNo()];
    putMail(old.box, shippedMail(`old1-${n}`, seenNo, "Acme Old"));
    putMail(old.box, shippedMail(`old2-${n}`, fresh, "Acme Fresh"));
    // v3.3.0 已经读到第 1 封
    const pg = join(dir, "old-pglite");
    const client = new PGlite(pg);
    const db = drizzle(client) as unknown as AppDb;
    await applyMigrations(db);
    await db.insert(mailCheckpoints).values({ mailboxKey: `127.0.0.1:${old.user}:INBOX`, uidValidity: "7", lastUid: 1 });
    await db.insert(sourceRecords).values({ source: "custom", externalId: "uid-1", dedupeKey: buildDedupeKey("custom", "uid-1")!, receivedAt: new Date("2026-12-01T00:00:00Z"), subject: "DEMO older mail without an id", processStatus: "ignored" });
    await client.close();

    let home = "";
    const server = await startTestServer({
      name: "mail-old",
      env: boardEnv({ PGLITE_DATA_DIR: pg }),
      prepare: (h) => {
        home = h;
        const mailbox = { provider: "qq", user: old.user, host: "127.0.0.1", port: old.port, auth: seal(old.pass, join(h, "secret.key")), verifiedAt: "2026-12-20T01:00:00.000Z", savedAt: "2026-12-20T01:00:00.000Z" };
        writeFileSync(join(h, "app-settings.json"), JSON.stringify({ trackPollMinutes: null, dailySync: null, setupDone: true, backup: {}, mailbox, mailAuto: false, updatedAt: "2026-12-20T01:00:00.000Z" }));
      },
    });
    try {
      const b = board(() => server);
      const view = (await b.call("GET", "/api/settings/mail")).json;
      expect(view.mailboxes).toHaveLength(1);
      expect(view.mailboxes[0]).toMatchObject({ provider: "qq", user: old.user, hasAuthCode: true, enabled: true });
      expect(view.mailbox).toMatchObject({ provider: "qq", user: old.user, hasAuthCode: true });
      const oldId = view.mailboxes[0].id;

      expect((await b.pull()).status).toBe(200);
      expect(old.box.fetched, "接着上次的读，不从头读").toEqual([2]);
      expect(await b.orders()).toContain(fresh);
      expect(readAsV330(home)).toEqual({ provider: "qq", user: old.user, host: "127.0.0.1", port: old.port, authCode: old.pass });

      const mail = shippedMail(`both-${n}`, both, "Acme Both");
      putMail(old.box, mail);
      const noId = orderNo();
      putMail(extra.box, shippedMail(null, noId, "Acme No Id"));
      putMail(extra.box, mail);
      putMail(extra.box, shippedMail(`extra-${n}`, extraNo, "Acme Extra"));
      await b.add(extra);
      expect((await b.boxes()).map((x) => [x.id, x.user])).toEqual([[oldId, old.user], [expect.any(String), extra.user]]);
      await b.pull();
      const list = await b.orders();
      expect([times(list, both), times(list, extraNo), times(list, noId)]).toEqual([1, 1, 1]);
      // 旧邮箱是 QQ、新邮箱是自定义：同一封信也只存一份
      expect((await b.sources()).filter((s) => String(s.subject).includes(both))).toHaveLength(1);
      expect(readAsV330(home)).toMatchObject({ user: old.user, authCode: old.pass });
      // 别的设置没被改掉
      expect(JSON.parse(readFileSync(join(home, "app-settings.json"), "utf8"))).toMatchObject({ setupDone: true, mailAuto: false });

      // 删掉第一个，旧版读到的换成剩下的那个
      await b.remove(oldId);
      expect(readAsV330(home)).toMatchObject({ user: extra.user, authCode: extra.pass });

      await stopProcessTree(server.child);
      const after = new PGlite(pg);
      const keys = (await after.query<{ mailbox_key: string; last_uid: number }>("SELECT mailbox_key, last_uid FROM mail_checkpoints")).rows;
      await after.close();
      expect(keys.find((k) => k.mailbox_key === `127.0.0.1:${old.user}:INBOX`)?.last_uid, "退回 v3.3.0 后也接着读").toBe(3);
    } finally {
      await server.stop();
    }
  });

  it("只在 .env 里设过邮箱：升级后照常读", async () => {
    const a = account();
    const no = orderNo();
    putMail(a.box, shippedMail(`env-${n}`, no, "Acme Env"));
    const server = await startTestServer({ name: "mail-env", env: boardEnv({ MAIL_PROVIDER: "qq", MAIL_USER: a.user, MAIL_AUTH_CODE: a.pass, MAIL_IMAP_HOST: "127.0.0.1", MAIL_IMAP_PORT: String(a.port) }) });
    try {
      const b = board(() => server);
      expect((await b.pull()).status).toBe(200);
      expect(await b.orders()).toContain(no);
      const view = await b.call("GET", "/api/settings/mail");
      expect([view.json.env.configured, view.text.includes(a.user)]).toEqual([true, false]);
    } finally {
      await server.stop();
    }
  });
});

it("7 不允许连内网的看板：每个邮箱都拦，一次也不去连", async () => {
  const [a, c] = [account(), account()];
  const server = await startTestServer({ name: "mail-private", env: boardEnv({ MAIL_ALLOW_PRIVATE_HOST: undefined }) });
  try {
    const b = board(() => server);
    const before = imap.connections();
    for (const x of [a, c]) {
      const tested = await b.call("PUT", "/api/settings/mail", b.inputOf(x));
      expect([tested.status, tested.text]).toEqual([400, expect.stringContaining("内网")]);
    }
    expect(await b.boxes()).toEqual([]);
    // 跳过测试直接存的，拉取时也要拦；第一个和第二个都一样
    for (const [x, host] of [[a, "127.0.0.1"], [c, "localhost"]] as const) await b.call("PUT", "/api/settings/mail", b.inputOf(x, { host, skipTest: true }));
    await b.pull();
    await b.auto();
    expect(await b.boxes()).toHaveLength(2);
    for (const x of await b.boxes()) {
      expect(await b.stateOf(x.id)).toContain("内网");
      const tried = await b.call("POST", "/api/mail/sync", { mailboxId: x.id });
      expect(tried.text).toContain("内网");
    }
    expect(imap.connections()).toBe(before);
  } finally {
    await server.stop();
  }
});

