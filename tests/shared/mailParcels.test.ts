/** 哪些信是在说「这个包裹里装了什么」，照信怎么分。标题、商品、单号全是编的。 */
import { describe, expect, it } from "vitest";
import { isDeliveredMail, isParcelMail, isShippedMail, parcelShares } from "../../shared/domain/mailParcels.ts";
import { foldRepeats } from "../../shared/domain/stock.ts";

describe("发货、派送、签收信", () => {
  it.each([
    "已发货：“DEMO 保温杯”", "正在派送：“DEMO”", "配送途中： 订单编号 250-9600001-1000001", "已送达：“DEMO”",
    "発送のお知らせ｜250-9600001-1000001", "発送済み：「DEMO カップ」", "配達中：「DEMO」", "配達完了：「DEMO」",
    "Shipped: ‘DEMO cup’", "Dispatched: ‘DEMO cup’", "Your Amazon.co.uk order has been dispatched", "Out for delivery: “DEMO”", "Arriving today: “DEMO”", "Delivered: “DEMO”",
    "Versandt: „DEMO Tasse“", "Ihre Bestellung wurde versandt", "In Zustellung: „DEMO“", "Zugestellt: „DEMO“",
    // 商品名里的字不算
    "已发货：“DEMO 未来机器人”", "Shipped: ‘DEMO Review Notebook’",
  ])("是：%s", (subject) => expect(isParcelMail(subject)).toBe(true));

  it.each([
    null, "", "已订购：“DEMO 已发货贴纸”", "Ordered: ‘DEMO Shipped sticker’", "Bestellt: „DEMO“", "您的订单尚未发货", "発送予定日のお知らせ", "お届け予定日の変更",
    "Delivery attempted: ‘DEMO’", "Your package will be delivered later than expected", "How was your delivery?", "Your order has not shipped", "Ihre Bestellung wurde noch nicht versandt", "派送延误：“DEMO”",
  ])("不是：%s", (subject) => expect(isParcelMail(subject)).toBe(false));
});

describe("说送到了的信", () => {
  it.each(["已送达：“DEMO”", "您的包裹已送达", "已送達：「DEMO」", "已签收：“DEMO”", "配達済み：「DEMO」", "お届け済み：「DEMO」", "配達完了：「DEMO」", "Zugestellt: „DEMO“", "Geliefert: „DEMO“", "Fwd: 已送达：“DEMO 未来机器人 取件码贴纸”"])("是：%s", (s) => expect(isDeliveredMail(s)).toBe(true));
  it.each([
    null, "", "已发货：“DEMO”", "正在派送：“DEMO 已送达贴纸”", "尚未送达：“DEMO”", "包裹未能确认已送达", "预计明天送达", "将于明天送达：“DEMO”", "お届け予定日の変更", "配達中：「DEMO 配達済みスタンプ」",
    "您的退货已送达：“DEMO”", "换货商品已送达", "您的包裹 已发货 已配送 正在派件 已送达 将于 12月16日 送达 订单编号 250-9600001-1000001", "注文日 2026年12月1日 配達済み DEMO カップ", "您的包裹已送达取件点", "已送达便利店，请尽快取货", "お受け取り店舗に配達済み", "Versandt: „DEMO Zugestellt“", "Ihr Paket konnte nicht zugestellt werden", "Ihre Rücksendung wurde zugestellt",
  ])("不是：%s", (s) => expect(isDeliveredMail(s)).toBe(false));
});

/** 固定的随机数，每次跑都一样 */
function dice(seed: number) {
  let s = seed;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 2 ** 32) * n);
  };
}

describe("随便怎么组合", () => {
  const NAMES = ["DEMO 保温杯", "DEMO 保温杯 蓝色", "DEMO 折叠台灯", "DEMO 收纳盒"];
  const shuffle = <T,>(list: readonly T[], roll: (n: number) => number) => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = roll(i + 1);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };

  it("不会分得比买的多，不改件数，信和商品的先后不影响结果", () => {
    let shared = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const roll = dice(seed);
      const pick = <T,>(list: readonly T[]) => list[roll(list.length)]!;
      const rows = Array.from({ length: 1 + roll(4) }, (_, i) => ({ id: `i${i}`, name: pick(NAMES), quantity: 1 + roll(3), unitPrice: pick([null, "900", "700"]), sku: null, cancelled: roll(8) === 0, boxes: [], apart: roll(6) === 0 ? true : null }));
      const boxes = Array.from({ length: 2 + roll(2) }, (_, i) => ({ id: `b${i}`, no: roll(8) ? `JD960000000${i}` : "" }));
      const mails = Array.from({ length: roll(5) }, () => ({ no: pick(boxes).no, items: Array.from({ length: 1 + roll(2) }, () => ({ name: pick(NAMES), quantity: 1 + roll(2), unitPrice: pick([undefined, 900, 700]) })) })).filter((m) => m.no);
      const was = roll(3) ? [] : Array.from({ length: 1 + roll(3) }, () => ({ itemId: pick(rows).id, packageId: pick(boxes).id, quantity: 1 + roll(2) }));
      const sizes = new Map(rows.map((r) => [r.id, r.quantity]));
      const run = (own: typeof rows, letters: typeof mails) => parcelShares(foldRepeats(own), sizes, boxes, letters, { was });
      const got = run(rows, mails);
      const about = `第 ${seed} 组`;
      const text = (list: typeof got) => list.map((s) => `${s.itemId} ${s.packageId} ${s.quantity}`).sort();
      expect(text(run(shuffle(rows, roll), shuffle(mails, roll))), about).toEqual(text(got));
      expect(new Set(got.map((s) => `${s.itemId} ${s.packageId}`)).size, about).toBe(got.length);
      for (const r of rows) expect(got.filter((s) => s.itemId === r.id).reduce((n, s) => n + s.quantity, 0), about).toBeLessThanOrEqual(r.cancelled ? 0 : r.quantity);
      const packed = rows.map((r) => ({ ...r, boxes: got.filter((s) => s.itemId === r.id) }));
      const counts = (own: Parameters<typeof foldRepeats>[0]) => foldRepeats(own).map((r) => `${r.id} ${r.quantity}`).sort();
      expect(counts(packed), about).toEqual(counts(rows));
      if (got.length) shared++;
    }
    // 不能是因为什么都没分才全对
    expect(shared).toBeGreaterThan(500);
  });
});

describe("刚发出时的那封", () => {
  it.each(["已发货：“DEMO”", "発送済み：「DEMO」", "Shipped: “DEMO”", "Dispatched: ‘DEMO’", "Versandt: „DEMO“", "Ihre Amazon.de-Bestellung wurde versandt", "Ihr Paket wurde verschickt", "Versandbestätigung zu Ihrer Bestellung", "Ihr Paket wurde an DHL übergeben"])("是：%s", (s) => expect(isShippedMail(s)).toBe(true));
  it.each([
    "In Zustellung: „DEMO“", "Zugestellt: „DEMO“", "Zugestellt: „DEMO versandt“", "Ihr versandtes Paket wurde zugestellt", "Ihre Bestellung wurde noch nicht versandt", "Bestellt: „DEMO“",
    "配送途中：“DEMO”", "已送达：“DEMO”", "Out for delivery: “DEMO”", "Delivered: “DEMO shipped”",
  ])("不是：%s", (s) => expect(isShippedMail(s)).toBe(false));
});
