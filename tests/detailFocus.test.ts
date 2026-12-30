import { describe, expect, it } from "vitest";
import { NEEDS_BY_TRACK } from "../shared/domain/needsAction.ts";
import type { PackagePhase } from "../shared/domain/packageLight.ts";
import { customsWindow, detailFocus, durationZh, portStatsFrom, type FocusEvent, type PortSample, type WarehouseTrip } from "../src/domain/detailFocus.ts";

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

  describe("清关的地方只认目的地那头", () => {
    /** 一天一条，写成「清关在哪」 */
    const port = (lines: string[], trip?: WarehouseTrip) => customsWindow(lines.map((s, i) => ev(i * 24, s)), { delivered: false, trip })!.port?.label ?? null;

    it.each([
      ["起飞的机场", ["已揽收（东京）", "航班已起飞（名古屋）", "进口清关处理中"], null],
      ["国外中转一次", ["已揽收（纽约）", "到达（名古屋）", "航班已起飞（名古屋）", "进口清关处理中"], null],
      ["国外中转，后来到了上海", ["已揽收（纽约）", "航班已起飞（名古屋）", "到达（上海）", "进口清关处理中"], "上海"],
      ["中转那头也写了清关", ["已揽收（纽约）", "Clearance processing（NAGOYA）"], null],
      ["中转那头也写了清关，后来到了上海", ["已揽收（纽约）", "Clearance processing（NAGOYA）", "Clearance processing（SHANGHAI）"], "上海"],
      ["香港中转", ["已揽收（洛杉矶）", "到达（香港）", "进口清关处理中"], null],
      ["清关那条写着国内的口岸", ["航班已起飞（名古屋）", "进口清关处理中（上海）"], "上海"],
      ["到了国内的口岸", ["航班已起飞（名古屋）", "已到达口岸（宁波）", "进口清关处理中"], "宁波"],
      ["派送的城市不是口岸", ["航班已起飞（名古屋）", "进口清关处理中", "派送中（杭州）"], null],
      ["派送的城市不是口岸，前面写过的才是", ["到达（上海）", "进口清关处理中", "派送中（杭州）"], "上海"],
      ["放行那条顺带提到派送，写的是口岸", ["航班已起飞（名古屋）", "进口清关处理中", "海关放行，即将安排派送（上海）"], "上海"],
    ])("%s", (_, lines, want) => expect(port(lines as string[])).toBe(want));

    const toJapan = { country: "JP", until: null };
    it.each([
      ["从别国寄去日本仓", ["已揽收（法兰克福）", "到达（成田）", "进口清关处理中"], toJapan, "成田"],
      ["从国内寄去日本仓", ["已揽收（深圳）", "航班已起飞（深圳）", "进口清关处理中（成田）"], toJapan, "成田"],
      ["从日本仓寄回来", ["已揽收（东京）", "航班已起飞（名古屋）", "进口清关处理中"], toJapan, null],
      ["从日本仓寄回来，到了上海", ["已揽收（东京）", "航班已起飞（名古屋）", "进口清关处理中（上海）"], toJapan, "上海"],
      ["从美国仓寄回来，在日本中转", ["已揽收（纽约）", "到达（名古屋）", "进口清关处理中"], { country: "US", until: null }, null],
      ["看不出从哪寄来的，不猜", ["已揽收", "进口清关处理中（成田）"], toJapan, null],
      ["轨迹写了到仓，后面的清关在国内", ["已揽收（法兰克福）", "到达（成田）", "转运仓已入库", "进口清关处理中"], toJapan, null],
      ["手填了到仓那天，后面的清关在国内", ["已揽收（法兰克福）", "到达（成田）", "已发往中国", "进口清关处理中"], { country: "JP", until: T0 + 40 * H }, null],
      ["到仓那天以前的清关在仓库那头", ["已揽收（法兰克福）", "到达（成田）", "进口清关处理中"], { country: "JP", until: T0 + 80 * H }, "成田"],
    ])("寄去国外转运仓：%s", (_, lines, trip, want) => expect(port(lines as string[], trip as WarehouseTrip)).toBe(want));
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
      ["tax", "等待缴税", "税款已缴清"],
    ])("%s：下一步是去办，不是等放行；办好了、换了单号、到了取件点就不再说", (need, asks, done) => {
      const wait = [...inCustoms, at(45, asks)];
      expect(next(wait)).toEqual({ action: "needs", needs: [need], hint: NEEDS_BY_TRACK });
      expect(next([...wait, at(46, done)]).action).toBe("wait");
      expect(next(wait, { quietSince: T0 + 48 * H }).action).toBe("wait");
      expect(next(wait, { phase: "awaiting_pickup" }).action).toBe("none");
    });

    it("申报没说谁去办的、税写明别人缴的：照旧等放行，写明拿不准问承运商；停更久了照旧叫人联系承运商", () => {
      const wait = [...inCustoms, at(45, "申报有误")];
      for (const s of ["申报有误", "税费未付，由承运商代缴"]) expect(next([...inCustoms, at(45, s)]), s).toEqual({ action: "wait", hint: "轨迹提到申报或税费，没说要你去办，拿不准就问承运商" });
      expect(detailFocus({ phase: "customs", quietSince: T0 + 45 * H, events: wait, nowMs: T0 + 120 * H, portStats: null })!.next.action).toBe("contact");
      expect(next(inCustoms).hint).toBe("放行后会转国内派送");
    });
  });

  it("customs without enough port samples says it cannot compare", () => {
    const f = detailFocus({ ...base, events: inCustoms, nowMs: T0 + 50 * H, portStats: {} })!;
    expect(f.detail).toContain("宁波口岸清关样本还不够");
    expect(f.next.action).toBe("wait");
  });

  it("认不出口岸：只写「进口清关处理中」，不写起飞的机场；寄去日本转运仓的照旧写", () => {
    const events = [ev(0, "已揽收（法兰克福）"), ev(20, "到达（成田）"), ev(44, "进口清关处理中")];
    const portStats = { narita: { key: "narita", label: "成田", n: 9, p50Hours: 1, p75Hours: 2 } };
    const f = detailFocus({ ...base, events, nowMs: T0 + 50 * H, portStats })!;
    expect(f.headline).toBe("进口清关处理中");
    expect(f.detail).toBe("清关已 6 小时，认不出清关口岸，暂时没法和别的包裹比。");
    expect(f.next).toEqual({ action: "wait", hint: "放行后会转国内派送" });
    const g = detailFocus({ ...base, events, nowMs: T0 + 50 * H, portStats, trip: { country: "JP", until: null } })!;
    expect(g.headline).toBe("成田进口清关处理中");
    expect(g.detail).toContain("高于成田口岸近 9 票清关中位数");
    expect(detailFocus({ ...base, events, nowMs: T0 + 50 * H, portStats: null, trip: { country: "JP", until: null } })!.next).toEqual({ action: "wait", hint: "放行后会送去转运仓" });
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
