/**
 * v3.15 「没拉过的日子」：记一段读过的、算最近 90 天、从旧操作记录里补。
 * 邮箱、信、操作记录全是编的，不连任何邮箱。时间都写北京时间。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, mailCoverage as rows, sourceRecords, syncRuns } from "../../server/db/schema.ts";
import { mailAccounts, saveMailbox, setMailboxEnabled } from "../../server/services/appSettings.ts";
import { mailBoxId } from "../../server/services/mailIngest/config.ts";
import { mailCoverage, noteCoverage, seedCoverage } from "../../server/services/mailIngest/coverage.ts";
import { addDays, dayDiff, shLocal, shMs } from "../../src/domain/mailWindow.ts";

const TODAY = "2026-06-30";
const at = (local: string) => new Date(shMs(local)!);
const NOW = at(`${TODAY}T15:00`);
/** 最近 90 天的头一天、最后一天 */
const FIRST = addDays(TODAY, -90);
const LAST = addDays(TODAY, -1);
/** 北京那一天的最后一刻，按日期拉的就记到这里 */
const endOf = (day: string) => new Date(at(day).getTime() + 86_400_000 - 1);
const range = (from: string, to = from) => ({ from, to, days: dayDiff(from, to) + 1 });

let db: Awaited<ReturnType<typeof createMemoryDb>>["db"];
let client: PGlite;
let dir = "";

beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "wuliu-coverage-"));
  vi.stubEnv("APP_SETTINGS_PATH", join(dir, "app-settings.json"));
  vi.stubEnv("SECRET_KEY_PATH", "");
  for (const k of ["MAIL_PROVIDER", "MAIL_USER", "MAIL_AUTH_CODE", "MAIL_IMAP_HOST", "MAIL_IMAP_PORT"]) vi.stubEnv(k, "");
  await client.exec("TRUNCATE mail_coverage, source_records, sync_runs, audit_logs CASCADE");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const box = (user = "alice.demo@qq.com", provider = "qq", id?: string) => saveMailbox({ id, provider, user, host: `imap.${provider}.example.com`, port: 993, authCode: "DEMO-CODE" });
const LABEL: Record<string, string> = { "alice.demo@qq.com": "al***mo@qq.com", "bruno.demo@qq.com": "br***mo@qq.com" };

/** 设置里那一格的邮箱，记在哪个编号下 */
const boxId = (id: string) => {
  const a = mailAccounts().find((x) => x.id === id);
  return a ? mailBoxId(a) : id;
};
/** 按日期完整读过 from–to 这几天 */
const days = (mailboxId: string, from: string, to = from) => noteCoverage(db, { mailboxId: boxId(mailboxId), kind: "window", from: at(from), to: endOf(to) });
const chain = (mailboxId: string, from: string, to: string, restart?: boolean) => noteCoverage(db, { mailboxId: boxId(mailboxId), kind: "chain", from: at(from), to: at(to), restart });
const stored = async () =>
  (await db.select().from(rows)).map((r) => `${r.kind} ${shLocal(r.fromAt.getTime())} – ${shLocal(r.toAt.getTime())}`).sort();
const view = async (now = NOW) => (await mailCoverage(db, now)).mailboxes;
const one = async (now = NOW) => {
  const all = await view(now);
  expect(all).toHaveLength(1);
  return all[0]!;
};

let seq = 0;
const letter = (local: string, over: Partial<typeof sourceRecords.$inferInsert> = {}) => {
  const key = `demo-${++seq}`;
  return db.insert(sourceRecords).values({ source: "qq_mail", externalId: key, dedupeKey: key, receivedAt: at(local), ...over });
};

describe("记一段读过的", () => {
  it("按日期拉的：重叠、相接的合成一段，隔开的各是一段，邮箱之间不混", async () => {
    await days("a", "2026-06-01", "2026-06-03");
    await days("a", "2026-06-10");
    await days("b", "2026-06-04");
    expect(await stored()).toHaveLength(3);
    await days("a", "2026-06-04", "2026-06-05");
    await days("a", "2026-06-02");
    expect(await stored()).toEqual(["window 2026-06-01T00:00 – 2026-06-05T23:59", "window 2026-06-04T00:00 – 2026-06-04T23:59", "window 2026-06-10T00:00 – 2026-06-10T23:59"]);
    await days("a", "2026-06-06", "2026-06-09");
    expect(await stored()).toEqual(["window 2026-06-01T00:00 – 2026-06-10T23:59", "window 2026-06-04T00:00 – 2026-06-04T23:59"]);
  });

  it("接着上次拉的：往后延长，不看 from；晚到的旧结果不往回缩；和按日期拉的分开记", async () => {
    await chain("a", "2026-06-01T09:00", "2026-06-01T09:00");
    await days("a", "2026-06-01");
    // 中间几次没读完，没有叫它；下一次读完就一起补上
    await chain("a", "2026-06-05T09:00", "2026-06-05T09:00");
    await chain("a", "2026-06-04T09:00", "2026-06-04T09:00");
    expect(await stored()).toEqual(["chain 2026-06-01T09:00 – 2026-06-05T09:00", "window 2026-06-01T00:00 – 2026-06-01T23:59"]);
  });

  it("邮箱重建：另起一段，原来那段留着，以后延长新的那段", async () => {
    await chain("a", "2026-06-01T09:00", "2026-06-05T09:00");
    await chain("a", "2026-06-08T09:00", "2026-06-08T09:00", true);
    await chain("a", "2026-06-10T09:00", "2026-06-10T09:00");
    expect(await stored()).toEqual(["chain 2026-06-01T09:00 – 2026-06-05T09:00", "chain 2026-06-08T09:00 – 2026-06-10T09:00"]);
  });

  it("同时写不丢", async () => {
    await Promise.all([
      ...Array.from({ length: 10 }, (_, i) => days("a", addDays("2026-06-01", i))),
      ...Array.from({ length: 10 }, (_, i) => chain("a", "2026-06-01T09:00", `${addDays("2026-06-01", i)}T09:00`)),
    ]);
    expect(await stored()).toEqual(["chain 2026-06-01T09:00 – 2026-06-10T09:00", "window 2026-06-01T00:00 – 2026-06-10T23:59"]);
  });

  it("时间反了、不对的不记", async () => {
    await days("a", "2026-06-05", "2026-06-01");
    await noteCoverage(db, { mailboxId: "a", kind: "window", from: new Date(NaN), to: NOW });
    expect(await stored()).toEqual([]);
  });
});

describe("最近 90 天", () => {
  it("一次没拉过：90 天都没拉过，不含今天；停用的不列；没接邮箱是空的", async () => {
    expect(await view()).toEqual([]);
    const id = box();
    expect(await view()).toEqual([{ id, label: LABEL["alice.demo@qq.com"], gaps: [{ from: FIRST, to: LAST, days: 90 }], unsure: [] }]);
    setMailboxEnabled(id, false);
    expect(await view()).toEqual([]);
  });

  it("90 天的边：头一天、最后一天算在里面，再早的和今天不算", async () => {
    const id = box();
    await letter(`${addDays(FIRST, -1)}T23:59`);
    await letter(`${FIRST}T00:00`);
    await letter(`${LAST}T23:59`);
    await letter(`${TODAY}T00:00`);
    expect((await one()).unsure).toEqual([range(FIRST), range(LAST)]);
    await days(id, addDays(FIRST, -5), addDays(LAST, -1));
    expect(await one()).toMatchObject({ gaps: [], unsure: [range(LAST)] });
  });

  it("按北京日期换天：UTC 还是昨天，北京已经是今天", async () => {
    const id = box();
    await days(id, FIRST, "2026-06-30");
    expect((await one(at("2026-06-30T23:59"))).gaps).toEqual([]);
    expect((await one(at("2026-07-02T00:01"))).gaps).toEqual([range("2026-07-01")]);
  });

  it("只盖住半天的不算拉过；两段合起来跨过午夜、盖满的算", async () => {
    const id = box();
    await days(id, FIRST, "2026-06-20");
    await chain(id, "2026-06-21T10:00", "2026-06-23T10:00");
    // 21 日缺上午，23 日缺下午
    expect((await one()).gaps).toEqual([range("2026-06-21"), range("2026-06-23", LAST)]);
    await noteCoverage(db, { mailboxId: boxId(id), kind: "window", from: at("2026-06-20T18:00"), to: at("2026-06-21T10:00") });
    expect((await one()).gaps).toEqual([range("2026-06-23", LAST)]);
  });

  it("两段之间差 1 分钟以内算接着的，再多就不算", async () => {
    const id = box();
    await days(id, FIRST, "2026-06-27");
    await noteCoverage(db, { mailboxId: boxId(id), kind: "window", from: at("2026-06-28T00:00"), to: at("2026-06-28T12:00") });
    await chain(id, "2026-06-28T12:01", "2026-06-29T12:00");
    expect((await one()).gaps).toEqual([range(LAST)]);
    await client.exec("DELETE FROM mail_coverage WHERE kind = 'chain'");
    await chain(id, "2026-06-28T12:02", "2026-06-29T12:00");
    expect((await one()).gaps).toEqual([range("2026-06-28", LAST)]);
  });

  it("没盖住、库里有那天的信：不确定；连着的日子合成一段", async () => {
    const id = box();
    await days(id, FIRST, "2026-06-20");
    for (const d of ["2026-06-20", "2026-06-23", "2026-06-24"]) await letter(`${d}T08:00`, { mailboxId: boxId(id) });
    // 别家的、手动粘贴的不算
    await letter("2026-06-26T08:00", { source: "gmail" });
    await letter("2026-06-27T08:00", { source: "manual" });
    expect(await one()).toMatchObject({
      gaps: [range("2026-06-21", "2026-06-22"), range("2026-06-25", LAST)],
      unsure: [range("2026-06-23", "2026-06-24")],
    });
  });

  it("两个同一家的邮箱：写了是谁的只算谁的，没写的两个都不确定，另一家不受影响", async () => {
    const a = box();
    const b = box("bruno.demo@qq.com");
    const c = box("carla.demo@gmail.com", "gmail");
    for (const id of [a, b, c]) await days(id, FIRST, "2026-06-20");
    await letter("2026-06-22T08:00", { mailboxId: boxId(a) });
    await letter("2026-06-24T08:00");
    // 删掉重加过的邮箱，编号换了，也只知道是哪一家
    await letter("2026-06-25T08:00", { mailboxId: "demo-removed" });
    await days(b, "2026-06-25");
    const unsure = Object.fromEntries((await view()).map((m) => [m.id, m.unsure]));
    expect(unsure).toEqual({ [a]: [range("2026-06-22"), range("2026-06-24", "2026-06-25")], [b]: [range("2026-06-24")], [c]: [] });
  });

  it("很早的拉取没记读全没有：那段日子没拉到信也写说不准，不说没拉过", async () => {
    box();
    await letter("2026-06-10T08:00");
    await db.insert(auditLogs).values({ actor: "u", action: "mail.sync", objectType: "sync_run", summary: "旧版拉信", createdAt: at("2026-06-20T09:00"), diff: { fetched: 1 } });
    const v = await one();
    expect(v.unsure).toEqual([range("2026-06-10", "2026-06-20")]);
    expect(v.gaps).toEqual([range(FIRST, "2026-06-09"), range("2026-06-21", LAST)]);
  });

  it("那一格换了别的地址：以前读过的不算到新地址上；换回来还认得", async () => {
    const { id } = mailAccounts()[0] ?? { id: "" };
    expect(id).toBe("");
    box("alice.demo@qq.com");
    const slot = mailAccounts()[0]!.id;
    await days(slot, FIRST, LAST);
    expect((await one()).gaps).toEqual([]);
    box("bruno.demo@qq.com", "qq", slot);
    expect((await one()).gaps).toEqual([range(FIRST, LAST)]);
    box("alice.demo@qq.com", "qq", slot);
    expect((await one()).gaps).toEqual([]);
  });
});

describe("从以前的操作记录补", () => {
  type Box = Record<string, unknown>;
  const read = (id: string, over: Box = {}): Box => ({ id, label: LABEL["alice.demo@qq.com"], ok: true, fetched: 3, inserted: 3, duplicates: 0, ...over });
  /** 一次拉取：开始的时间记在 sync_runs，读完两分钟后写操作记录 */
  const pulled = async (local: string, boxes: Box[] | undefined, diff: Record<string, unknown> = {}) => {
    const [run] = await db.insert(syncRuns).values({ kind: "mail_sync", mode: "manual", status: "ok", startedAt: at(local) }).returning();
    await db.insert(auditLogs).values({
      actor: "mail_job",
      action: "mail.sync",
      objectType: "sync_run",
      objectId: run!.id,
      summary: "同步 demo",
      createdAt: new Date(at(local).getTime() + 120_000),
      diff: { range: "since_last", fetchMode: "incremental", unreadOnly: false, stopped: false, backlog: 0, mailboxes: boxes, ...diff },
    });
  };

  it("接着上次拉的：从第一次读完连到最后一次，第一次之前的不算；中途停过、出错的不断", async () => {
    const id = box();
    await pulled("2026-06-01T09:00", [read(id)], { fetchMode: "initial" });
    await pulled("2026-06-02T09:00", [read(id)], { stopped: true });
    await pulled("2026-06-03T09:00", [read(id, { ok: false })]);
    await pulled("2026-06-04T09:00", [read(id)], { backlog: 12 });
    await pulled("2026-06-05T09:00", [read(id)]);
    await pulled("2026-06-06T09:00", [read(id)], { stopped: true });
    expect(await seedCoverage(db)).toBe(1);
    expect(await stored()).toEqual(["chain 2026-06-01T09:00 – 2026-06-05T09:00"]);
    // 补完接着用：下次读完，从 5 日接到那时候
    await chain(id, "2026-06-08T09:00", "2026-06-08T09:00");
    expect(await stored()).toEqual(["chain 2026-06-01T09:00 – 2026-06-08T09:00"]);
  });

  it("按日期、按天数拉的：到开始那一刻为止；连着的合成一段", async () => {
    const id = box();
    await pulled("2026-06-20T10:30", [read(id)], { range: "7d", fetchMode: "range" });
    await pulled("2026-06-21T10:30", [read(id)], { range: "window", fetchMode: "range", window: { from: "2026-06-20T00:00", to: "2026-06-21T23:59" } });
    await pulled("2026-06-22T10:30", [read(id)], { range: "window", fetchMode: "range", window: { from: "2026-04-01T00:00", to: "2026-04-03T23:59" } });
    await pulled("2026-06-23T10:30", [read(id)], { range: "30d", fetchMode: "range", stopped: true });
    await seedCoverage(db);
    expect(await stored()).toEqual(["window 2026-04-01T00:00 – 2026-04-03T23:59", "window 2026-06-13T10:30 – 2026-06-21T10:30"]);
  });

  it("旧记录缺字段、只拉未读、日期不对的：都不算", async () => {
    const id = box();
    const w = { range: "window", fetchMode: "range", window: { from: "2026-06-01T00:00", to: "2026-06-02T23:59" } };
    await pulled("2026-06-20T09:00", undefined, w);
    for (const over of [{ unreadOnly: true }, { unreadOnly: undefined }, { stopped: undefined }, { backlog: undefined }, { backlog: 1 }, { window: undefined }, { window: { from: "2026-02-30T00:00", to: "x" } }, { range: undefined }]) {
      await pulled("2026-06-20T10:00", [read(id)], { ...w, ...over });
    }
    await pulled("2026-06-20T11:00", [read(id, { ok: undefined }), read(id, { paused: true }), read(id, { skipped: true }), read(id, { label: undefined })], w);
    // 没有那次开始的时间
    await db.insert(auditLogs).values({ actor: "mail_job", action: "mail.sync", summary: "同步 demo", diff: { ...w, unreadOnly: false, stopped: false, backlog: 0, mailboxes: [read(id)] } });
    await db.insert(auditLogs).values({ actor: "mail_job", action: "mail.sync", summary: "同步 demo", diff: null });
    expect(await seedCoverage(db)).toBe(0);
    expect((await one()).gaps).toEqual([{ from: FIRST, to: LAST, days: 90 }]);
  });

  it("停在哪个邮箱：前面读完的算，最后读的那个不算", async () => {
    const a = box();
    const b = box("bruno.demo@qq.com");
    const c = box("carla.demo@gmail.com", "gmail");
    const label = LABEL["bruno.demo@qq.com"];
    await pulled("2026-06-20T09:00", [read(a), read(b, { label }), read(c, { skipped: true, label: "ca***mo@gmail.com" })], { stopped: true, range: "7d", fetchMode: "range" });
    await seedCoverage(db);
    expect((await db.select().from(rows)).map((r) => r.mailboxId)).toEqual([boxId(a)]);
  });

  it("邮箱重建过：和上次之间断开；重建那次没读完，也从那时断开", async () => {
    const id = box();
    await pulled("2026-06-01T09:00", [read(id)], { fetchMode: "initial" });
    await pulled("2026-06-03T09:00", [read(id)]);
    await pulled("2026-06-06T09:00", [read(id)], { fetchMode: "initial" });
    await pulled("2026-06-08T09:00", [read(id)]);
    await pulled("2026-06-11T09:00", [read(id)], { fetchMode: "initial", stopped: true });
    await pulled("2026-06-13T09:00", [read(id)]);
    await seedCoverage(db);
    expect(await stored()).toEqual(["chain 2026-06-01T09:00 – 2026-06-03T09:00", "chain 2026-06-06T09:00 – 2026-06-08T09:00", "chain 2026-06-11T09:02 – 2026-06-13T09:00"]);
  });

  it("几个邮箱一起拉：重建只写了最后读的那个，前面的照常延长", async () => {
    const a = box();
    const b = box("bruno.demo@qq.com");
    const both = [read(a), read(b, { label: LABEL["bruno.demo@qq.com"] })];
    await pulled("2026-06-01T09:00", both, { fetchMode: "initial" });
    await pulled("2026-06-05T09:00", both, { fetchMode: "initial" });
    await seedCoverage(db);
    const of = async (id: string) => (await db.select().from(rows)).filter((r) => r.mailboxId === boxId(id)).map((r) => shLocal(r.fromAt.getTime())).sort();
    expect(await of(a)).toEqual(["2026-06-01T09:00"]);
    expect(await of(b)).toEqual(["2026-06-01T09:00", "2026-06-05T09:00"]);
  });

  it("只拉未读跳过了已读的信：从那时断开；没有未读的那次什么都没跳过，不断", async () => {
    const id = box();
    await pulled("2026-06-01T09:00", [read(id)], { fetchMode: "initial" });
    await pulled("2026-06-02T09:00", [read(id, { fetched: 0 })], { unreadOnly: true });
    await pulled("2026-06-03T09:00", [read(id)]);
    await pulled("2026-06-05T09:00", [read(id)], { unreadOnly: true });
    await pulled("2026-06-07T09:00", [read(id)]);
    await seedCoverage(db);
    expect(await stored()).toEqual(["chain 2026-06-01T09:00 – 2026-06-03T09:00", "chain 2026-06-05T09:02 – 2026-06-07T09:00"]);
  });

  it("同一个邮箱改过地址：旧地址读过的不算到新地址上；打码后重名带序号的认得", async () => {
    const id = box("old.demo@qq.com");
    box("bruno.demo@qq.com", "qq", id);
    await pulled("2026-06-01T09:00", [read(id, { label: "ol***mo@qq.com" })], { range: "7d", fetchMode: "range" });
    await pulled("2026-06-20T09:00", [read(id, { label: `${LABEL["bruno.demo@qq.com"]}（2）` })], { range: "7d", fetchMode: "range" });
    await seedCoverage(db);
    expect(await stored()).toEqual(["window 2026-06-13T09:00 – 2026-06-20T09:00"]);
  });

  it("重复叫、已经记过新的：不再算，不会多出来", async () => {
    const id = box();
    await pulled("2026-06-01T09:00", [read(id)], { fetchMode: "initial" });
    await pulled("2026-06-05T09:00", [read(id)]);
    const said = await Promise.all([seedCoverage(db), seedCoverage(db)]);
    expect(said.sort()).toEqual([0, 1]);
    await pulled("2026-06-09T09:00", [read(id)]);
    expect(await seedCoverage(db)).toBe(0);
    expect(await stored()).toEqual(["chain 2026-06-01T09:00 – 2026-06-05T09:00"]);
  });
});
