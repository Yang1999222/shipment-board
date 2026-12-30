/** 清关到了哪只有一份判断（packageLight.ts 的 customsState）：状态灯、详情的清关时间、运输地图结论一样。句子都是编的。 */
import { describe, expect, it } from "vitest";
import { mapPhaseOf } from "../../server/services/transitMap.ts";
import { customsState, packagePhase } from "../../shared/domain/packageLight.ts";
import { customsWindow, detailFocus } from "../../src/domain/detailFocus.ts";
import { findMilestones, segmentDays } from "../../src/domain/segments.ts";

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 1);
/** 一天一条 */
const track = (...s: string[]) => s.map((summary, i) => ({ at: T0 + i * 24 * H, summary }));
const days = (...s: string[]) => segmentDays(findMilestones(track(...s), { delivered: true }));

/** 最后几条轨迹是这些时，三处各怎么说 */
const look = (...after: string[]) => {
  const evs = track("已揽收", "航班已起飞", "进口清关处理中", ...after);
  const { at: last, summary: latest } = evs[evs.length - 1]!;
  const phase = packagePhase({ stage: "in_transit", latest });
  return {
    灯: phase === "customs",
    详情还没放行: customsWindow(evs, { delivered: false })!.done == null,
    详情卡片: detailFocus({ events: evs, phase, quietSince: last, nowMs: last + H, portStats: null })!.kind === "customs",
    地图: mapPhaseOf(evs, { forwarded: false, stage: "in_transit" }) === "customs",
  };
};

describe("灯、详情、地图说的一样", () => {
  it.each([
    "等待海关放行", "海关不予放行，请联系寄件人", "快件正在清关，清关完成后将安排派送", "海关查验中", "Package has not been released by customs",
    "Clearance incomplete - documents required", "Zollabfertigung nicht abgeschlossen", "通関許可待ち", "Import Scan",
    "正在等待收货人提供补充资料（身份证信息等）", "Additional information is required to process through customs",
    "【上海市】邮件需申报，请前往办理后领取", "请补缴税款后领取", "请补缴税款后安排派送", "Awaiting tax payment",
  ])("还在清关：%s", (s) => expect(look(s)).toEqual({ 灯: true, 详情还没放行: true, 详情卡片: true, 地图: true }));

  it.each([
    "海关放行", "已完成进口清关", "清关手续已办理完毕", "清关完成后已交国内快递", "Inbound Out of Customs", "Released",
    "正在派送，签收前请当面查验",
    "Verzollung abgeschlossen", "Zollfreigabe erteilt", "通関手続きが完了しました", "税関を通過しました",
  ])("已经过了：%s", (s) => expect(look(s)).toEqual({ 灯: false, 详情还没放行: false, 详情卡片: false, 地图: false }));
});

describe("放行后又被拦下", () => {
  it.each([
    ["海关查验通过", "等待海关放行"],
    ["Clearance completed", "Held by customs"],
    ["派送中", "海关查验中"],
  ])("还在清关：%s → %s", (...s) => expect(look(...s)).toEqual({ 灯: true, 详情还没放行: true, 详情卡片: true, 地图: true }));

  it.each([
    ["海关查验通过", "等待海关放行", "海关放行"],
    ["海关放行", "海关查验中", "派送中"],
    ["海关放行", "派送中", "派送中，请开箱查验后签收"],
    ["海关放行", "海关查验中", "已交国内承运商顺丰"],
  ])("后来过了：%s → %s → %s", (...s) => expect(look(...s)).toEqual({ 灯: false, 详情还没放行: false, 详情卡片: false, 地图: false }));

  it("已签收的照旧：到最后一次放行为止", () => {
    expect(days("航班已起飞", "进口清关处理中", "海关放行", "海关查验中", "已签收")).toEqual({ international: 1, customs: 1, domestic: 2 });
  });
});

describe("清关从哪条到哪条", () => {
  it("出口那头的清关不算，从到了这边才开始", () => {
    expect(days("出口清关中", "出口海关放行", "航班已起飞", "进口清关处理中", "海关放行", "派送中", "已签收")).toMatchObject({ international: 1, customs: 1, domestic: 2 });
  });

  it("等着放行的不算放行，等到真的放行那条", () => {
    expect(days("航班已起飞", "进口清关处理中", "等待海关放行", "海关放行", "派送中", "已签收")).toEqual({ international: 1, customs: 2, domestic: 2 });
    expect(days("航班已起飞", "进口清关处理中", "清关完成后将安排派送", "派送中", "已签收")).toEqual({ international: 1, customs: 2, domestic: 1 });
  });

  it("一直没写清关，只写着要申报、补税的，清关从那条开始", () => {
    expect(days("航班已起飞", "邮件需申报，请前往办理后领取", "已放行", "派送中", "已签收")).toEqual({ international: 1, customs: 1, domestic: 2 });
    expect(days("航班已起飞", "请补缴税款后安排派送", "派送中", "已签收")).toEqual({ international: 1, customs: 1, domestic: 1 });
  });

  it("派送那条提醒收件人当面查验，清关到这条为止", () => {
    expect(days("航班已起飞", "进口清关处理中", "正在派送，签收前请当面查验", "已签收")).toEqual({ international: 1, customs: 1, domestic: 1 });
  });

  it("没写过放行、也没写派送的，不拿等放行那条凑数", () => {
    expect(days("航班已起飞", "进口清关处理中", "等待海关放行", "已签收")).toEqual({ international: 1 });
  });

  it("只写「进口」的照样算", () => {
    expect(days("航班已起飞", "Import Scan", "派送中", "已签收")).toEqual({ international: 1, customs: 1, domestic: 1 });
  });

  it("只写「Released」的：前面提过清关才算放行", () => {
    expect([customsState("Released"), customsState("Released", true), customsState("Not released", true)]).toEqual([null, "done", null]);
  });
});
