/** 备注里看板自己记的几句（核实队列建单时接在商品名后面的），给人看之前去掉；人写的一个字不动。单号、商品全是编的。 */
import { describe, expect, it } from "vitest";
import { notedName, shownNote } from "../../shared/domain/orderNote.ts";

const TAIL = "核实确认创建 #1a2b3c4d";
const BY_TRACKING = "以运单 JD9600000000001 作为订单键";

describe("看板自己记的几句", () => {
  it.each<[string, string, string | null]>([
    ["商品名后面跟着一句", `DEMO 保温杯；${TAIL}`, "DEMO 保温杯"],
    ["拆分新建的", "DEMO 保温杯；核实拆分创建 #00ffab12", "DEMO 保温杯"],
    ["没有订单号的，三句都有", `DEMO 保温杯；批量确认：有运单缺订单键；${BY_TRACKING}；${TAIL}`, "DEMO 保温杯"],
    ["没读到商品名，全是这几句", `${BY_TRACKING}；${TAIL}`, null],
    ["只有最后那句", TAIL, null],
    ["两张单合并过，接在中间", `DEMO 保温杯；${TAIL}；DEMO 毛巾；${BY_TRACKING}；核实确认创建 #99887766`, "DEMO 保温杯；DEMO 毛巾"],
    ["合并过，开头那张没有商品名", `${BY_TRACKING}；${TAIL}；DEMO 毛巾`, "DEMO 毛巾"],
    ["后面人又补了几个字", `DEMO 保温杯；${TAIL}\n给朋友带的`, "DEMO 保温杯\n给朋友带的"],
    ["商品名里有分号", `DEMO 杯；蓝色；${TAIL}`, "DEMO 杯；蓝色"],
    ["单号里有空格、横线", `DEMO 杯；以运单 1Z 999 AA1-01 2345 作为订单键；${TAIL}`, "DEMO 杯"],
  ])("%s", (_, stored, shown) => expect(shownNote(stored)).toBe(shown));

  it.each([
    "DEMO 保温杯", "给朋友带的；要送礼盒", "；开头就是分号", " 前后有空格 ", "核实过了，是我买的", "核实确认创建", "核实确认创建 #1a2b3c4d 这句是我自己抄的", "以运单为准，作为订单键不行", "我记的：核实确认创建 #1a2b3c4d",
    "第一行\n\n第二行；", "批量确认：有运单缺订单键吗？",
  ])("人写的「%s」原样", (text) => expect(shownNote(text)).toBe(text));

  it("空的还是空的", () => {
    expect([shownNote(null), shownNote(undefined), shownNote("")]).toEqual([null, null, ""]);
  });

  it("当商品名用时只取第一段，前面是这几句的跳过", () => {
    expect([`DEMO 杯；${TAIL}`, `${BY_TRACKING}；${TAIL}`, `${TAIL}；DEMO 毛巾；要送礼盒`, "DEMO 杯\n备注", null].map(notedName)).toEqual(["DEMO 杯", "", "DEMO 毛巾", "DEMO 杯", ""]);
  });

  it("很长的备注也不慢", () => {
    const at = performance.now();
    for (const s of ["以运单 ".repeat(20_000), `${"；".repeat(60_000)}核实确认创建 #`, `${TAIL}；`.repeat(5_000), `以运单 ${"1".repeat(100_000)}`]) shownNote(s);
    expect(performance.now() - at).toBeLessThan(500);
  });
});
