/** 演示数据放进库里以后，几个界面该看到什么（补价格、按邮件核对、转运费建议）。 */
import { expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { ForwarderFee } from "../../shared/contracts/forwarderFees.ts";
import type { MailFix, UnpricedOrders } from "../../shared/contracts/stock.ts";
import { createMemoryDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orders } from "../../server/db/schema.ts";
import { forwarderFees } from "../../server/services/forwarderFees.ts";
import { backfillMailAmounts } from "../../server/services/mailIngest/amounts.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";
import { seedMoneyDemo } from "./moneyDemo.ts";

it("自动补一单、三单给线索、一单金额少记、五封转运费建议", async () => {
  const { db, client } = await createMemoryDb();
  try {
    await applyMigrations(db);
    const ids = await seedMoneyDemo(db);
    expect(await backfillMailAmounts(db)).toMatchObject({ filled: 1 });
    expect((await backfillMailAmounts(db)).filled).toBe(0);
    await ensureStock(db);
    expect((await db.select().from(orders).where(eq(orders.id, ids.auto)))[0]).toMatchObject({ amount: "1234.0000", currency: "JPY" });

    const empty = (await call(db, "GET", "/api/stock/unpriced")).json as UnpricedOrders;
    const clues = new Map(empty.orders.map((o) => [o.orderId, o.mailed.map((m) => `${m.what} ${m.amount} ${m.currency}`)]));
    expect(ids.unsure.map((id) => clues.get(id))).toEqual([["小计加进口费押金 45.9 EUR"], ["2 封发货信加起来 2700 JPY"], ["合计加回礼品卡 50 USD", "合计，已减掉礼品卡 30 USD"]]);
    expect(clues.get(ids.blank)).toEqual([]);

    const fixes = (await call(db, "GET", "/api/stock/mail-check")).json.fixes as MailFix[];
    expect(fixes).toMatchObject([{ orderId: ids.short, lines: [], amount: { from: "4000", amount: "4608", currency: "JPY" } }]);

    const fees = (await call(db, "GET", "/api/tidy/forwarder-fees")).json.items as ForwarderFee[];
    // 单子上数个数用的就是同一个函数
    expect(await forwarderFees(db)).toEqual(fees);
    expect(fees.map((f) => [f.kind, f.amount, f.currency, f.reason ? "不能记" : f.note ? "要确认" : "能记"])).toEqual([
      ["shipped", null, null, "不能记"],
      ["shipped", "90", "HKD", "不能记"],
      ["shipped", "72", "HKD", "要确认"],
      ["payable", "56", "HKD", "能记"],
      ["shipped", "70", "CNY", "能记"],
    ]);
    expect(fees[4]).toMatchObject({ forwarder: "Buy&Ship", name: "DEMO 手环 黑色 等 2 种", trackingNos: ["DEMO20000001", "DEMO20000002"], weightText: "3 磅" });
  } finally {
    await client.close();
  }
}, 60_000);
