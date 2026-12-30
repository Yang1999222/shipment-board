import { describe, expect, it } from "vitest";
import { NEEDS_BY_TRACK } from "../shared/domain/needsAction.ts";
import type { PackagePhase } from "../shared/domain/packageLight.ts";
import { customsWindow, detailFocus, durationZh, portStatsFrom, type FocusEvent, type PortSample } from "../src/domain/detailFocus.ts";

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 0, 0);
const ev = (h: number, summary: string, raw: string | null = null): FocusEvent => ({ at: T0 + h * H, summary, raw });

const inCustoms = [
  ev(0, "Delaware 转运仓已入库"),
  ev(20, "New York JFK 航班起飞"),
  ev(40, "宁波 口岸货站 到达"),
  ev(44, "宁波 北仑 海关查验，清关中", "[NGB-CUSTOMS] Shipment arrived at import customs clearance facility"),
];

const ports = (n: number, hours: number[]) => {
  const samples: PortSample[] = Array.from({ length: n }, (_, i) => ({ port: "ningbo", label: "宁波", doneAt: T0 - i * H, hours: hours[i % hours.length]! }));
  return portStatsFrom(samples);
};

describe("customsWindow", () => {
  it("finds the clearance start, the port and no release yet", () => {
    const w = customsWindow(inCustoms, { delivered: false })!;
    // 从到口岸那条算起：灯从那条开始就写「清关中」
    expect(w.start).toBe(T0 + 40 * H);
    expect(w.done).toBeNull();
    expect(w.port?.key).toBe("ningbo");
  });

  it("uses the release (or the first domestic delivery) as the end", () => {
    const w = customsWindow([...inCustoms, ev(90, "海关放行"), ev(100, "Shenzhen 派送中")], { delivered: false })!;
    expect(w.done).toBe(T0 + 90 * H);
    const w2 = customsWindow([...inCustoms, ev(80, "宁波 鄞州 营业点 派送中")], { delivered: false })!;
    expect(w2.done).toBe(T0 + 80 * H);
  });

  it("falls back to the last known place before clearance when the customs events name none", () => {
    const w = customsWindow([ev(0, "Tokyo 转运中心已入库"), ev(10, "Narita 航班起飞"), ev(20, "上海 浦东 到达"), ev(22, "进口清关中")], { delivered: false })!;
    expect(w.port?.key).toBe("shanghai");
  });

  it("returns null when the package never reached customs", () => {
    expect(customsWindow([ev(0, "Delaware 转运仓已入库")], { delivered: false })).toBeNull();
  });
});

describe("portStatsFrom", () => {
  it("takes the latest 30 per port and needs at least 5", () => {
    const old = Array.from({ length: 10 }, (_, i): PortSample => ({ port: "ningbo", label: "宁波", doneAt: T0 - 1000 * H - i, hours: 500 }));
    const recent = Array.from({ length: 30 }, (_, i): PortSample => ({ port: "ningbo", label: "宁波", doneAt: T0 - i * H, hours: 48 }));
    const few = Array.from({ length: 4 }, (_, i): PortSample => ({ port: "shanghai", label: "上海", doneAt: T0 - i, hours: 10 }));
    const s = portStatsFrom([...old, ...recent, ...few]);
    expect(s.ningbo).toEqual({ key: "ningbo", label: "宁波", n: 30, p50Hours: 48, p75Hours: 48 });
    expect(s.shanghai).toBeUndefined();
  });
});

describe("durationZh", () => {
  it("writes hours below two days and half days above", () => {
    expect(durationZh(0.2)).toBe("不到 1 小时");
    expect(durationZh(36)).toBe("36 小时");
    expect(durationZh(48)).toBe("2 天");
    expect(durationZh(60)).toBe("2.5 天");
  });
});

describe("detailFocus", () => {
  const base = { phase: "customs", quietSince: T0 + 44 * H } as const;

  it("customs, slower than the port and quiet for 72 hours → contact the carrier", () => {
    const f = detailFocus({ ...base, events: inCustoms, nowMs: T0 + 116 * H, portStats: ports(30, [24, 48, 48, 60]) })!;
    expect(f.kind).toBe("customs");
    expect(f.headline).toBe("宁波进口清关处理中");
    expect(f.detail).toBe("清关已 3 天，已停更 3 天，高于宁波口岸近 30 票清关中位数（2 天）。");
    expect(f.next.action).toBe("contact");
    expect(f.tone).toBe("stale");
  });

  it("灯没说在清关的，不写「进口清关处理中」", () => {
    const f = detailFocus({ phase: "domestic", quietSince: T0 + 46 * H, events: [...inCustoms, { at: T0 + 46 * H, summary: "已交国内承运商" }], nowMs: T0 + 50 * H, portStats: null })!;
    expect(f.kind).toBe("moving");
    expect(f.headline).toContain("国内派送");
  });

  it("清关比平常久但没停更是黄的，停更了才是红的", () => {
    const portStats = ports(30, [6, 8, 8, 10]);
    expect(detailFocus({ ...base, events: inCustoms, nowMs: T0 + 80 * H, portStats })!.tone).toBe("warn");
    expect(detailFocus({ ...base, events: inCustoms, nowMs: T0 + 92 * H, portStats })!.tone).toBe("stale");
  });

  it("customs within the usual time → wait", () => {
    const f = detailFocus({ ...base, events: inCustoms, nowMs: T0 + 56 * H, portStats: ports(12, [24, 48, 60]) })!;
    expect(f.detail).toBe("清关已 16 小时，宁波口岸近 12 票清关中位数 2 天。");
    expect(f.next).toEqual({ action: "wait", hint: "通常 2.5 天 内放行，再等等" });
    expect(f.tone).toBe("normal");
  });

  describe("轨迹写着在等收件人办", () => {
    const at = (h: number, summary: string): FocusEvent => ({ at: T0 + h * H, summary });
    const next = (events: FocusEvent[], { quietSince = events.at(-1)!.at, phase = "customs" as PackagePhase } = {}) => detailFocus({ phase, quietSince, events, nowMs: T0 + 50 * H, portStats: null })!.next;

    it.each([
      ["docs", "正在等待收货人提供补充资料（身份证信息等）", "已成功上传收货人信息"],
      ["declare", "邮件需申报，请前往办理后领取", "已完成申报"],
      ["tax", "请补缴税款后领取", "税款已缴清"],
    ])("%s：下一步是去办，不是等放行；办好了、换了单号、到了取件点就不再说", (need, asks, done) => {
      const wait = [...inCustoms, at(45, asks)];
      expect(next(wait)).toEqual({ action: "needs", needs: [need], hint: NEEDS_BY_TRACK });
      expect(next([...wait, at(46, done)]).action).toBe("wait");
      expect(next(wait, { quietSince: T0 + 48 * H }).action).toBe("wait");
      expect(next(wait, { phase: "awaiting_pickup" }).action).toBe("none");
    });

    it("没说谁去办的：照旧等放行，写明拿不准问承运商；停更久了照旧叫人联系承运商", () => {
      const wait = [...inCustoms, at(45, "税费未付")];
      expect(next(wait)).toEqual({ action: "wait", hint: "轨迹提到申报或税费，没说要你去办，拿不准就问承运商" });
      expect(detailFocus({ phase: "customs", quietSince: T0 + 45 * H, events: wait, nowMs: T0 + 120 * H, portStats: null })!.next.action).toBe("contact");
      expect(next(inCustoms).hint).toBe("放行后会转国内派送");
    });
  });

  it("customs without enough port samples says it cannot compare", () => {
    const f = detailFocus({ ...base, events: inCustoms, nowMs: T0 + 50 * H, portStats: {} })!;
    expect(f.detail).toContain("宁波口岸清关样本还不够");
    expect(f.next.action).toBe("wait");
  });

  it("not in customs and quiet for 3+ days → contact", () => {
    const f = detailFocus({ phase: "intl_transit", quietSince: T0 + 20 * H, events: inCustoms.slice(0, 2), nowMs: T0 + 100 * H, portStats: null })!;
    expect(f.kind).toBe("quiet");
    expect(f.headline).toBe("纽约 · 国际运输");
    expect(f.detail).toBe("已停更 3.5 天，最后一条在纽约。");
    expect(f.next.action).toBe("contact");
  });

  it("moving normally has no next step", () => {
    const f = detailFocus({ phase: "intl_transit", quietSince: T0 + 20 * H, events: inCustoms.slice(0, 2), nowMs: T0 + 25 * H, portStats: null })!;
    expect(f.kind).toBe("moving");
    expect(f.detail).toBe("最新轨迹在 5 小时前。");
    expect(f.next.action).toBe("none");
  });

  it("在转运仓等合箱：放多久都不说停更，也不叫人联系承运商", () => {
    const f = detailFocus({ phase: "at_warehouse", quietSince: T0, events: inCustoms.slice(0, 1), nowMs: T0 + 24 * 5 * H, portStats: null })!;
    expect(f.kind).toBe("moving");
    expect(f.headline).toContain("已入仓");
    expect(f.detail).toBe("最新轨迹在 5 天前。");
    expect(f.tone).toBe("normal");
    expect(f.next.action).toBe("none");
    // 以前的轨迹提过清关，也照记下的阶段
    const g = detailFocus({ phase: "at_warehouse", quietSince: T0, events: inCustoms, nowMs: T0 + 24 * 9 * H, portStats: null })!;
    expect(g.headline).toContain("已入仓");
    expect(g.next.action).toBe("none");
  });

  it("换了新单号从换的那刻算；没单号的不算停更；比现在晚的不算最新", () => {
    const events = inCustoms.slice(0, 2);
    const at = { phase: "intl_transit", events, nowMs: T0 + 100 * H, portStats: null } as const;
    expect(detailFocus({ ...at, quietSince: T0 + 90 * H })!.next.action).toBe("none");
    expect(detailFocus({ ...at, quietSince: null })!.next.action).toBe("none");
    const future = detailFocus({ ...at, quietSince: T0 + 20 * H, events: [...events, ev(200, "Tokyo 预计派送")] })!;
    expect(future.headline).toBe("纽约 · 国际运输");
    expect(future.next.action).toBe("contact");
  });

  it("delivered or no events → no card", () => {
    expect(detailFocus({ ...base, phase: "delivered", events: inCustoms, nowMs: T0, portStats: null })).toBeNull();
    expect(detailFocus({ ...base, events: [], nowMs: T0, portStats: null })).toBeNull();
  });
});
