/**
 * 包裹状态灯（R1.10，docs/REQUIREMENTS_ARCHITECTURE_v3.md §2.2.1）。
 *
 * 一个包裹走到哪一步、停没停更、亮什么灯，全看板只在这里判断：首页五列、清单、我的转运、
 * 物流动态检测、运单详情、库存、地图、待办、AI 都用它，不各写一套。
 * 只看包裹自己的：阶段、当前单号、最新那条轨迹。不看商品名，也不看订单的状态和最新动态。
 */

/** 超过这么久没有新轨迹，也没换过单号，就是停更。 */
export const STALE_AFTER_MS = 48 * 3_600_000;
/** 比现在晚这么多以上的轨迹（承运商时区写错了）不算最新。 */
export const FUTURE_GRACE_MS = 3_600_000;

export type PackagePhase =
  | "awaiting_inbound"
  | "at_warehouse"
  | "intl_transit"
  | "customs"
  | "domestic"
  | "awaiting_pickup"
  | "delivered"
  | "cancelled";

export const PHASE_LABEL: Record<PackagePhase, string> = {
  awaiting_inbound: "待入仓",
  at_warehouse: "已入仓",
  intl_transit: "国际运输",
  customs: "清关中",
  domestic: "国内派送",
  awaiting_pickup: "待取件",
  delivered: "已签收",
  cancelled: "已取消",
};

/** none = 空心圈：没有状态可看 */
export type LightColor = "gray" | "blue" | "purple" | "yellow" | "red" | "green" | "none";

export type LightPackage = {
  /** packages.stage */
  stage: string | null | undefined;
  trackingNo: string | null | undefined;
  /** 包裹自己最新那条轨迹的字 */
  latest: string | null | undefined;
  /** 最后一条轨迹的时间 */
  lastEventAt: string | null | undefined;
  /** 换上当前单号的时间（合箱发出、填后续单号）；一直是第一个单号的、新单号已经查到轨迹的没有 */
  trackingSince?: string | null;
};

const CUSTOMS = /清关|通关|报关|海关|口岸|查验|放行|customs|clearance|zoll|通関|税関/i;
/** 出口那头的清关：货还没出发国，不用用户管，算国际运输 */
const EXPORT = /出口(清关|报关|通关|海关|查验)|export[ -](customs|clearance)|customs[ -]export|輸出通関|ausfuhr\S*/gi;
/** 出口那头的口岸：还没到清关 */
const ORIGIN_PORT = /(离开|驶离|始发|出口|起运).{0,6}口岸/;
const CUSTOMS_WORD = /清关|通关|报关|海关|查验|customs|clearance|zoll|通関|税関/i;
const CUSTOMS_DONE =
  /[清通]关(手续)?(已经?)?(完成|成功|完毕|结束|放行)|已(完成)?[清通]关|(?<![待未])放行(?!中)|(?<!not )(?<!not yet )(?<!un)(released|cleared)\b|clearance.{0,12}(complete|finished)|(complete|finished).{0,12}clearance|(?<!nicht )(verzollt|freigegeben)|(verzollung|zollabfertigung).{0,16}(abgeschlossen|beendet)|通関.{0,8}(完了|許可)|輸入許可/i;
const DOMESTIC = /派送|揽收|营业点|网点|顺丰|中通|圆通|韵达|申通|极兔|京东快递/;
const INTL = /航班|离港|中转机场|货站|安检放行|国际|JFK|浦东|仁川|特拉华/;

/** 这条轨迹说的是正在清关（已经放行的不算）。 */
export function inCustoms(text: string | null | undefined): boolean {
  const t = String(text || "").replace(EXPORT, " ");
  if (!CUSTOMS.test(t) || CUSTOMS_DONE.test(t)) return false;
  return CUSTOMS_WORD.test(t) || !ORIGIN_PORT.test(t);
}

/** 包裹走到哪一步。先看记下的阶段，在路上的再看最新那条轨迹。 */
export function packagePhase(p: Pick<LightPackage, "stage" | "latest">): PackagePhase {
  const stage = p.stage || "";
  if (stage === "delivered" || stage === "cancelled" || stage === "at_warehouse" || stage === "awaiting_pickup") return stage;
  const text = String(p.latest || "");
  if (stage === "customs" || inCustoms(text)) return "customs";
  if (DOMESTIC.test(text) && !INTL.test(text)) return "domestic";
  if (stage === "pending_ship" && !INTL.test(text)) return "awaiting_inbound";
  return "intl_transit";
}

const time = (iso: string | null | undefined): number | null => {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) && t > 0 ? t : null;
};

/** 停更从哪一刻算起：最后一条轨迹和换上当前单号，取晚的。没单号的没有；没轨迹、也没换过单号的没有。 */
export function quietSince(p: Omit<LightPackage, "latest">, nowMs: number): number | null {
  if (!String(p.trackingNo || "").trim()) return null;
  const at = time(p.lastEventAt);
  const since = Math.max(at != null && at <= nowMs + FUTURE_GRACE_MS ? at : 0, time(p.trackingSince) ?? 0);
  return since || null;
}

/** 停更了多少小时；没停更的 null。已入仓、已签收、已取消的不算停更。 */
export function staleHours(p: Omit<LightPackage, "latest">, nowMs: number, afterMs = STALE_AFTER_MS): number | null {
  if (p.stage === "delivered" || p.stage === "cancelled" || p.stage === "at_warehouse") return null;
  const since = quietSince(p, nowMs);
  return since != null && nowMs - since >= afterMs ? Math.floor((nowMs - since) / 3_600_000) : null;
}

/** 「停更 72 小时」；96 小时起写天。 */
export const staleText = (hours: number) => (hours < 96 ? `停更 ${hours} 小时` : `停更 ${Math.floor(hours / 24)} 天`);

export type PackageLight = {
  color: LightColor;
  phase: PackagePhase;
  /** 「清关中」 */
  label: string;
  /** 停更了多少小时；没停更 null */
  staleHours: number | null;
  /** 标签上的字：「清关中 · 停更 72 小时」 */
  text: string;
  /** 鼠标放上去、读屏念的：比 text 多说一句为什么是空心 */
  title: string;
};

const MOVING = new Set<PackagePhase>(["intl_transit", "customs", "domestic"]);

export function packageLight(p: LightPackage, nowMs: number): PackageLight {
  const phase = packagePhase(p);
  const label = PHASE_LABEL[phase];
  const hours = staleHours(p, nowMs);
  if (hours != null) {
    const text = `${label} · ${staleText(hours)}`;
    return { color: "red", phase, label, staleHours: hours, text, title: text };
  }
  const lit = (color: LightColor, title = label): PackageLight => ({ color, phase, label, staleHours: null, text: label, title });
  if (phase === "delivered") return lit("green");
  if (phase === "cancelled") return lit("none");
  if (phase === "at_warehouse") return lit("purple");
  if (phase === "awaiting_inbound") return lit("gray");
  if (phase === "awaiting_pickup") return lit("yellow");
  if (MOVING.has(phase) && !String(p.trackingNo || "").trim()) return lit("none", `${label}，还没填单号`);
  const at = time(p.lastEventAt);
  // 换了单号（合箱发出、填后续单号），最新那条还是上一个单号的
  if ((time(p.trackingSince) ?? 0) > (at ?? 0)) return lit("none", `${label}，新单号还没查到物流`);
  if (at == null) return lit("none", `${label}，还没查到物流`);
  return lit(phase === "customs" ? "yellow" : "blue");
}

/** 还没有包裹的单：等着发货。 */
export const NO_PACKAGE_LIGHT: PackageLight = {
  color: "gray",
  phase: "awaiting_inbound",
  label: PHASE_LABEL.awaiting_inbound,
  staleHours: null,
  text: PHASE_LABEL.awaiting_inbound,
  title: "还没有包裹",
};

/** 一行里有几个包裹：按最急的亮。 */
const URGENCY: LightColor[] = ["red", "yellow", "blue", "gray", "none", "purple", "green"];

export function combineLights(lights: readonly PackageLight[]): PackageLight {
  const live = lights.filter((l) => l.phase !== "cancelled");
  if (!live.length) return lights[0] ?? NO_PACKAGE_LIGHT;
  // 同色的取停更最久的
  const worst = live.reduce((a, b) => {
    const d = URGENCY.indexOf(b.color) - URGENCY.indexOf(a.color);
    return d < 0 || (d === 0 && (b.staleHours ?? 0) > (a.staleHours ?? 0)) ? b : a;
  });
  if (live.length === 1) return worst;
  const count = (phase: PackagePhase) => live.filter((l) => l.phase === phase).length;
  const done = count("delivered");
  const inWarehouse = count("at_warehouse");
  const more =
    done && done < live.length
      ? `${done}/${live.length} 已签收`
      : inWarehouse && inWarehouse < live.length
        ? `${inWarehouse}/${live.length} 已入仓`
        : live.some((l) => l.phase !== worst.phase)
          ? `共 ${live.length} 个包裹`
          : "";
  return more ? { ...worst, text: `${worst.text} · ${more}`, title: `${worst.title} · ${more}` } : worst;
}
