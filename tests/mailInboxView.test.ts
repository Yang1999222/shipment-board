/** v3.15.0 「收到的邮件」页面的小规则：标题怎么写、没拉过的日子、选订单、记发件人。 */
import { describe, expect, it } from "vitest";
import type { DayRange, MailRow } from "../shared/contracts/mailInbox.ts";
import { coverageLines, coverageText, leftToCheck, mailFrom, mailOrderOptions, mailTitle, nextMark, runText, senderToRemember } from "../src/lib/mailInboxView.ts";
import type { ApiOrder } from "../src/lib/ordersApi.ts";

const row = (over: Partial<MailRow> = {}, ref: Partial<MailRow["ref"]> = {}): MailRow => ({
  ref: { id: "m1", subject: "DEMO 杯 已发货", sender: "DEMO Shop <no-reply@shop.example>", at: "2026-12-28T01:30:00Z", hasText: true, boxes: ["gmail"], messageId: null, ...ref },
  state: "known", why: "按订单号认的", orders: [], reviewId: null, mark: null, note: "", mailbox: "ab***@mail.example", cleared: false, moved: false,
  can: { useful: false, move: true }, address: "no-reply@shop.example", rule: null, ...over,
});
const days = (from: string, to: string, n: number): DayRange => ({ from, to, days: n });

describe("一封信怎么写", () => {
  it("标题：网址不原样给；没标题、清掉了的照实写", () => {
    expect(mailTitle(row())).toBe("DEMO 杯 已发货");
    expect(mailTitle(row({}, { subject: "点 https://evil.example/x 领奖" }))).toBe("点 （网址） 领奖");
    expect(mailTitle(row({}, { subject: "  " }))).toBe("没有标题的信");
    expect(mailTitle(row({ cleared: true }, { subject: "", sender: null }))).toBe("标题和发件人满 90 天，清掉了");
  });

  it("发件人：写完整地址；名字和地址不是一回事时不只写名字", () => {
    expect(mailFrom(row())).toBe("DEMO Shop · no-reply@shop.example");
    expect(mailFrom(row({}, { sender: "no-reply@shop.example" }))).toBe("no-reply@shop.example");
    expect(mailFrom(row({}, { sender: null }))).toBe("没记发件人");
    expect(mailFrom(row({ cleared: true }, { sender: null }))).toBe("");
  });

  it("点了亮着的标记就是去掉它", () => {
    expect(nextMark(null, "todo")).toBe("todo");
    expect(nextMark("done", "todo")).toBe("todo");
    expect(nextMark("todo", "todo")).toBeNull();
  });
});

describe("以后这个发件人都这样", () => {
  it("有地址、还没记过一样的才问；好几封要是同一个发件人", () => {
    expect(senderToRemember([row()], "useful")).toBe("no-reply@shop.example");
    expect(senderToRemember([row({ rule: "useful" })], "useful")).toBeNull();
    // 记过「没用」，这次说有用：还是要问
    expect(senderToRemember([row({ rule: "useless" })], "useful")).toBe("no-reply@shop.example");
    expect(senderToRemember([row({ address: null })], "useful")).toBeNull();
    expect(senderToRemember([row(), row()], "useless")).toBe("no-reply@shop.example");
    expect(senderToRemember([row(), row({ address: "b@shop.example" })], "useless")).toBeNull();
    expect(senderToRemember([], "useless")).toBeNull();
  });
});

describe("没拉过的日子", () => {
  const box = { id: "box1", label: "ab***@mail.example", gaps: [days("2026-11-03", "2026-11-08", 6), days("2026-12-20", "2026-12-20", 1)], unsure: [days("2026-10-01", "2026-10-20", 20)] };

  it("近的在前；没拉过和说不准分开写", () => {
    expect(coverageLines(box).map((l) => [l.text, l.sure])).toEqual([
      ["12/20，1 天没拉过", true],
      ["11/3 – 11/8，6 天没拉过", true],
      ["10/1 – 10/20，20 天，不确定拉没拉全", false],
    ]);
  });

  it("补拉用整天，头一天零点到最后一天 23:59；超过 90 天的拆开，早的先拉", () => {
    expect(coverageLines(box)[1]!.windows).toEqual([{ from: "2026-11-03T00:00", to: "2026-11-08T23:59" }]);
    const long = coverageLines({ ...box, gaps: [days("2026-08-01", "2026-12-28", 150)], unsure: [] })[0]!.windows;
    expect(long).toEqual([{ from: "2026-08-01T00:00", to: "2026-10-29T23:59" }, { from: "2026-10-30T00:00", to: "2026-12-28T23:59" }]);
  });

  it("全拉过只写一句；没接邮箱不写", () => {
    expect(coverageText([{ ...box, gaps: [], unsure: [] }])).toBe("最近 90 天（不算今天）的信都拉过了。");
    expect(coverageText([box])).toBe("");
    expect(coverageText([])).toBe("");
  });
});

describe("只看这一次的", () => {
  it("写明是哪一次拉的", () => {
    expect(runText({ id: "r1", at: "2026-12-29T01:30:00Z", total: 18 })).toBe("只看 2026-12-29 09:30 拉的这一次，一共 18 封");
    expect(runText({ id: "r1", at: "坏的", total: 0 })).toBe("只看这一次拉的，一共 0 封");
  });
});

describe("认错了以后，原来那单要不要看一眼", () => {
  it("改过东西的、以前没记下来的要；记着没改到的不用", () => {
    const left = (lines: string[], sure: boolean) => ({ orderId: "o1", name: "DEMO 杯", lines, sure });
    expect(leftToCheck([left([], true), left(["实付：空 → 520 JPY"], true)])).toBe(true);
    expect(leftToCheck([left([], false)])).toBe(true);
    expect(leftToCheck([left([], true)])).toBe(false);
    expect(leftToCheck([])).toBe(false);
  });
});

describe("选订单", () => {
  const order = (id: string, over: Partial<ApiOrder>): ApiOrder => ({ id, platform: "amazon.co.jp", accountKey: null, orderNo: null, mergeKey: null, orderedAt: null, currency: null, amount: null, status: "", latestSummary: null, expectedDeliveryDate: null, notes: null, createdAt: "2026-12-01T00:00:00Z", updatedAt: "", ...over });

  it("新的在前；写清订单号、商品、平台、运单号；已经归着的那一单不列", () => {
    const list = [
      order("old", { orderNo: "250-0000001-0000001", orderedAt: "2026-11-01T00:00:00Z", items: [{ id: "i", name: "DEMO 杯", quantity: 1 }] }),
      order("new", { orderNo: null, orderedAt: "2026-12-20T00:00:00Z", items: [{ id: "i", name: "DEMO 灯", quantity: 1 }], packages: [{ trackingNo: "JD9300000003" }, { trackingNo: null }] as ApiOrder["packages"] }),
      order("mine", { orderedAt: "2026-12-25T00:00:00Z" }),
    ];
    const got = mailOrderOptions(list, ["mine"]);
    expect(got.map((o) => o.id)).toEqual(["new", "old"]);
    expect(got[0]!.label).toMatch(/^DEMO 灯 · .+ · JD9300000003$/);
    expect(got[1]!.label).toMatch(/^250-0000001-0000001 · DEMO 杯 · /);
    // 归在两单上、其实只是其中一单的：两单都要能选
    expect(mailOrderOptions(list, ["mine", "old"]).map((o) => o.id)).toEqual(["mine", "new", "old"]);
  });

  it("没有商品名时不把订单号写两遍", () => {
    const [only] = mailOrderOptions([order("a", { orderNo: "250-0000002-0000002" })]);
    expect(only!.label.match(/250-0000002-0000002/g)).toHaveLength(1);
  });
});
