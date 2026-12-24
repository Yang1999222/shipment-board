/** 长文字也不慢：正文 2 万字以内，读完一封总共不超过 200 毫秒；读出来的东西和原来一样。 */
import { describe, expect, it } from "vitest";
import { readForwarderMail } from "../../shared/domain/forwarderMail.ts";
import { isOrderConfirmation, orderLinesFromMails, readMailLines } from "../../shared/domain/mailItems.ts";
import { calmSubject, calmText } from "../../shared/domain/mailText.ts";
import { readMailMoney } from "../../shared/domain/money.ts";
import { extractMail, preferFullerProductName } from "../../src/domain/extract.ts";

const SIZE = 20_000;
const LIMIT = 200;
const fill = (unit: string) => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);

/** 一封信从头读一遍：抽单号和商品、读实付、读转运费 */
function readAll(subject: string, body: string) {
  const mail = extractMail({ subject, from: "auto@amazon.co.jp", bodyText: body, receivedAt: "2026-12-01" });
  readMailMoney({ subject, body });
  readForwarderMail({ subject: "货物已准备好派送", body });
  readForwarderMail({ subject, body });
  isOrderConfirmation(subject);
  return mail;
}
/** 机器忙的时候会偶尔慢一下，取三次里最快的 */
function cost(run: () => unknown): number {
  let best = Infinity;
  for (let i = 0; i < 3 && best > LIMIT / 4; i++) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

const WIDE = " ".repeat(60);
const TALL = "\n".repeat(60);
const UNITS: Record<string, string[]> = {
  空白: [" ", "\t", "\u3000", "\u00a0", "\n", " \n", "\r\n", "https://a "],
  数字: ["1", "1,", "1.", "1 ", "2026-", "250-", "9400 "],
  标签词: ["合计", "合计 ", "Total ", "Estimated ", "refund ", "运费 ", "总转运费用 ", "付款总数: 1 ", "数量: ", "Order # ", "Tracking ", "入库包裹 ", "250-1234567-1234567 ", "合计 1 JPY 小计 1 JPY "],
  标签词和空白: ["合计", "Total ", "数量:", "Order", "Tracking", "商品", "* a", "运费", "预计送达", "12月1日"].flatMap((w) => [w + WIDE, w + TALL]),
  日期和标点: ["1月1日", "明天 ", "周一", "12月1日 预计送达 ", ".", "…", "「", "“", "”", "* ", "* a\n", "* a 数量: 1 900 JPY\n", "x1", "TBA305000000001 "],
};
const BEFORE = ["", "合计", "* 商品 ", "Tracking "];

describe("长文字也不慢", () => {
  for (const [kind, units] of Object.entries(UNITS))
    it(`正文：${kind}`, () => {
      const slow = units.flatMap((u) => BEFORE.map((b) => ({ what: JSON.stringify(b + u), ms: cost(() => readAll("已发货", `${b}${fill(u)}x`)) }))).filter((r) => r.ms > LIMIT);
      expect(slow).toEqual([]);
    }, 60_000);

  it("标题", () => {
    const slow = [" ", "「", "“", "合计 ", "Ordered: ", "."].map((u) => ({ what: JSON.stringify(u), ms: cost(() => readAll(fill(u), "正文")) })).filter((r) => r.ms > LIMIT);
    expect(slow).toEqual([]);
  });

  it("一封信列了几千种不同的商品：最多认 200 种，合起来也快", () => {
    const body = Array.from({ length: 1500 }, (_, i) => `* DEMO${i}\n数量: 1`).join("\n");
    const items = readMailLines(body);
    expect(items).toHaveLength(200);
    const reads = Array.from({ length: 10 }, (_, i) => ({ confirmed: false, trackingNo: `DEMO1000000${i}`, items }));
    expect(cost(() => orderLinesFromMails(reads))).toBeLessThan(LIMIT);
  });
});

describe("读出来的和原来一样", () => {
  it("商品名里的全角空格、连着的两个空格原样留着", () => {
    const name = "DEMO　杯子  大号";
    const body = `Amazon.co.jp\n注文番号: 250-0000001-0000001\n* ${name}\n数量: 2\n900 JPY\n\n合計 1,800 JPY\n`;
    expect(readMailLines(body)).toEqual([{ name, quantity: 2, unitPrice: 900, currency: "JPY" }]);
    expect(extractMail({ subject: "已发货", from: "auto@amazon.co.jp", bodyText: body })).toMatchObject({ itemName: name, items: [{ name }] });
    expect(readMailLines(`* ${name}   数量: 1 900 JPY`)).toMatchObject([{ name, quantity: 1 }]);
  });
  it("空行多的信：离得远的「退款」不影响合计；换行是 \\r\\n 的也一样", () => {
    const body = `退款说明见网站${"\n".repeat(64)}合計 1,980円\n下一行`;
    for (const text of [body, body.replace(/\n/g, "\r\n")]) expect(readMailMoney({ subject: "已订购", body: text }).get("")?.paid).toEqual({ amount: 1980, currency: "JPY" });
    expect(readMailMoney({ subject: "已订购", body: "退款說明\n退款\n合計 1,980円" }).get("")?.paid).toBeNull();
  });
  it("名目和金额隔得很远，照样读得出", () => {
    expect(readMailMoney({ subject: "已订购", body: `订单合计${" ".repeat(4000)}900 JPY` }).get("")?.paid).toEqual({ amount: 900, currency: "JPY" });
  });
  it("结尾的引号、省略号去掉，中间的留着；订单号前面的「#」「:」可有可无", () => {
    expect(preferFullerProductName("「DEMO 杯子…大号」", "")).toBe("DEMO 杯子…大号");
    expect(preferFullerProductName("DEMO 杯子……", "DEMO 杯子 大号")).toBe("DEMO 杯子 大号");
    for (const label of ["Order ", "Order # ", "Order: ", "Order # : "]) expect(extractMail({ subject: "Shipped", from: "a@amazon.co.uk", bodyText: `${label}202-0000001-0000001` }).orderNo).toBe("202-0000001-0000001");
  });
  it("空白不超过 64 个字的一个字都不动，更长的截短、后面的空行还在", () => {
    const text = `a${" ".repeat(64)}b\r\n\r\n\r\n　c\t\td`;
    expect(calmText(text)).toBe(text);
    expect(calmText(`a${" ".repeat(500)}\n\n\nb`)).toBe(`a${" ".repeat(64)}\n\nb`);
    expect(calmSubject(null)).toBe("");
  });
});
