/** 后台补汇率：连点、连不上、停写、关库。单号、汇率全是编的。 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { fxRates, orders } from "../../server/db/schema.ts";
import { backfillOrderRates, buildBill, cachedBill } from "../../server/services/bill.ts";
import { invalidateFxIndex, refreshIfStale } from "../../server/services/fxRates.ts";
import { freezeWrites, unfreezeWrites } from "../../server/services/writeFreeze.ts";

let db: AppDb;
let client: PGlite;
let dir: string;
let asked: string[];
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "fx-backfill-"));
  vi.stubEnv("PGLITE_DATA_DIR", join(dir, "db"));
  vi.stubEnv("FX_REFRESH", "1");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  asked = [];
  invalidateFxIndex();
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (!client.closed) await client.close();
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const order = (day: string) => db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: `250-${String(++n).padStart(7, "0")}-0000001`, status: "运输中", amount: "1000", currency: "JPY", orderedAt: new Date(`${day}T00:00:00Z`) });
const rates = (url: string) => new Response(JSON.stringify({ rates: { [url.slice(url.indexOf("..") + 2, url.indexOf("?"))]: { CNY: 7, JPY: 140 } } }), { headers: { "Content-Type": "application/json" } });
/** 接口先不回，等 `go()` 才回 */
function slowApi(answer: (url: string) => Response) {
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  vi.stubGlobal("fetch", async (url: string) => (asked.push(String(url)), await gate, answer(String(url))));
  return go;
}
const stored = async () => (await db.select({ d: fxRates.day }).from(fxRates)).map((r) => r.d).sort();

describe("后台补汇率", () => {
  it("取着的时候又点了几次：只再排一次，后来补的那单也取到", async () => {
    await order("2026-03-03");
    const go = slowApi(rates);
    const first = backfillOrderRates(db);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await order("2026-04-07");
    const more = [1, 2, 3, 4, 5].map(() => backfillOrderRates(db));
    expect(new Set(more).size).toBe(1);
    go();
    await Promise.all([first, ...more]);
    expect(asked).toHaveLength(2);
    expect(await stored()).toEqual(["2026-03-03", "2026-04-07"]);
    // 都取完了，下一次照样能取
    await order("2026-05-05");
    await backfillOrderRates(db);
    expect(await stored()).toContain("2026-05-05");
  });
  it("没取到：几分钟内不再去等，过了再试", async () => {
    await order("2026-03-04");
    let down = true;
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(String(url));
      if (down) throw new Error("timeout");
      return rates(String(url));
    });
    expect(await backfillOrderRates(db)).toMatchObject({ failed: true });
    expect(await backfillOrderRates(db)).toMatchObject({ skipped: "failed_lately" });
    await buildBill(db, { year: 2026 });
    expect(asked).toHaveLength(1);
    down = false;
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 6 * 60_000);
    expect(await backfillOrderRates(db)).toMatchObject({ inserted: 1 });
  });
  it("后台正在取的时候打开账单：不等，先用已有的算；汇率到了再打开就是新的", async () => {
    await order("2026-03-05");
    const go = slowApi(rates);
    const run = backfillOrderRates(db);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    const early = await cachedBill(db, { year: 2026 });
    expect(await stored()).toEqual([]);
    go();
    await run;
    const late = await cachedBill(db, { year: 2026 });
    expect(JSON.stringify(late.orders)).not.toBe(JSON.stringify(early.orders));
    expect(asked).toHaveLength(1);
  });
  it("停写中不去取；取的时候才停写的，也不写进库；解冻以后照样取", async () => {
    await order("2026-03-06");
    freezeWrites({ reason: "测试" });
    expect(await backfillOrderRates(db)).toMatchObject({ skipped: "frozen" });
    expect(await refreshIfStale(db)).toMatchObject({ refreshed: false, reason: "frozen" });
    expect(asked).toEqual([]);
    unfreezeWrites();
    const go = slowApi((url) => (url.includes("..") ? rates(url) : new Response(JSON.stringify({ result: "success", rates: { USD: 1, CNY: 7, JPY: 140 } }), { headers: { "Content-Type": "application/json" } })));
    const runs = Promise.all([backfillOrderRates(db), refreshIfStale(db)]);
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    freezeWrites({ reason: "测试" });
    go();
    expect(await runs).toMatchObject([{ skipped: "frozen" }, { refreshed: false }]);
    expect(await stored()).toEqual([]);
    unfreezeWrites();
    expect(await backfillOrderRates(db)).toMatchObject({ inserted: 1 });
  });
  it("取的时候看板关了：不报没接住的错", async () => {
    const lost: unknown[] = [];
    const onLost = (e: unknown) => void lost.push(e);
    process.on("unhandledRejection", onLost);
    await order("2026-03-09");
    const go = slowApi(rates);
    const run = backfillOrderRates(db);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await client.close();
    go();
    expect(await run).toMatchObject({ failed: true });
    await new Promise((r) => setTimeout(r, 20));
    process.off("unhandledRejection", onLost);
    expect(lost).toEqual([]);
  });
});
