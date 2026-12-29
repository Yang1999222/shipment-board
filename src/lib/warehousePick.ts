/**
 * 运单详情 · 选择仓库（v2.52.0，Stitch「运单详情 · 选择仓库 / 已更换仓库」）。
 *
 * 右栏「收发路线」里的始发仓库可以下拉改成别的仓：服务商仓和自定义仓分两组，能搜索，
 * 每个仓写在仓几票；关联的转运商和本单不同的标出来；停用的仓库列在最后、不能选。
 * 只改本单记录的仓库（package_forwarding.warehouse），不影响承运商轨迹。
 */
import { FORWARDER_TABS, type ForwarderId, type PackageForwarding } from "./forwardingApi.ts";
import { forwarderLabel, warehouseFor, type Warehouse } from "./warehousesApi.ts";

export type WarehouseChoice = {
  w: Warehouse;
  /** 在仓票数（待入仓 + 已入仓） */
  inWh: number;
  /** 本单现在记的就是这个仓 */
  current: boolean;
  /** 仓库关联的转运商和本单认出的不同（本单是「其他」时不算） */
  otherForwarder: boolean;
  /** 停用的仓库不能选 */
  disabled: boolean;
};

export type WarehouseChoices = { provider: WarehouseChoice[]; custom: WarehouseChoice[] };

const norm = (s: string) => s.trim().toLowerCase();

/** 下拉里的两组仓库：按搜索词筛选，启用的在前、停用的在后，各自保持原来的顺序。 */
export function warehouseChoices(
  list: Warehouse[] | undefined,
  opts: { forwarder: ForwarderId; currentId: string | null; counts: Map<string, number>; search?: string },
): WarehouseChoices {
  const needle = norm(opts.search || "");
  const out: WarehouseChoices = { provider: [], custom: [] };
  const rows = (list || []).filter(
    (w) => !needle || [w.name, w.code, w.city, w.country, forwarderLabel(w.forwarder)].some((v) => norm(v).includes(needle)),
  );
  const ordered = [...rows.filter((w) => w.active), ...rows.filter((w) => !w.active)];
  for (const w of ordered) {
    const choice: WarehouseChoice = {
      w,
      inWh: opts.counts.get(w.id) || 0,
      current: w.id === opts.currentId,
      otherForwarder: Boolean(w.forwarder) && opts.forwarder !== "other" && w.forwarder !== opts.forwarder,
      disabled: !w.active,
    };
    (w.forwarder ? out.provider : out.custom).push(choice);
  }
  return out;
}

/** 选了一个仓库后保存用的转运商：沿用本单的；本单还没认出（其他）就用仓库关联的服务商。 */
export function forwarderForPick(current: PackageForwarding, picked: Warehouse | null): ForwarderId {
  if (current.forwarder !== "other") return current.forwarder;
  const f = picked?.forwarder;
  return f === "myus" || f === "buyandship" || f === "jchere" ? f : "other";
}

/** 始发仓库这一行怎么写：对上登记的仓库写名字和编码；只有文字就照写；都没有看运输段起点。 */
export function originLabel(
  fwd: PackageForwarding,
  list: Warehouse[] | undefined,
  legOrigin: string | null | undefined,
): { name: string; code: string | null; matched: Warehouse | null } {
  const matched = warehouseFor(fwd.warehouse, list);
  if (matched) return { name: matched.name, code: matched.code, matched };
  const text = fwd.warehouse?.trim() || legOrigin?.trim() || "";
  return { name: text || "还没记仓库", code: null, matched: null };
}

/** 「添加包裹」里选转运仓库的一格：code 是登记过的仓，空着就只是一家转运商。 */
export type WarehouseChip = {
  key: string;
  forwarder: ForwarderId;
  code: string;
  name: string;
  /** 小字：哪家的；仓库名里已经有了就不写 */
  from: string;
  /** 转运商自己的仓（不是自定义仓） */
  own: boolean;
};

const forwarderOf = (w: Pick<Warehouse, "forwarder">): ForwarderId => FORWARDER_TABS.find((f) => f.id === w.forwarder)?.id ?? "other";

/** 登记过、在用的仓一个一格；一个仓都没登记的转运商留着它的名字，免得选不到。 */
export function warehouseChips(list: readonly Warehouse[] | undefined): WarehouseChip[] {
  const own = (list ?? []).filter((w) => w.active).map((w): WarehouseChip => {
    const from = w.forwarder ? forwarderLabel(w.forwarder) : "";
    return { key: `w:${w.id}`, forwarder: forwarderOf(w), code: w.code, name: w.name, from: norm(w.name).includes(norm(from)) ? "" : from, own: Boolean(w.forwarder) };
  });
  const has = new Set((list ?? []).filter((w) => w.active && w.forwarder).map(forwarderOf));
  const rest = FORWARDER_TABS.filter((f) => f.id !== "other" && !has.has(f.id)).map((f): WarehouseChip => ({ key: f.id, forwarder: f.id, code: "", name: f.name, from: "", own: false }));
  return [...own, ...rest, { key: "other", forwarder: "other", code: "", name: "其他", from: "", own: false }];
}

/** 「添加包裹」里记的去向；byHand = 仓库名是自己写的，空着也不替人填。 */
export type Place = { forwarder: ForwarderId | "unknown" | null; warehouse: string; byHand: boolean };

/** 只知道转运商时，先选上这家登记的第一个仓。 */
export function withDefault(place: Place, chips: readonly WarehouseChip[]): Place {
  if (place.byHand || place.warehouse.trim()) return place;
  return { ...place, warehouse: chips.find((c) => c.own && c.forwarder === place.forwarder)?.code ?? "" };
}

/** 现在选着哪一格；写的是没登记过的仓库名，就是那家转运商那一格，它没有单独一格就算「其他」。 */
export function chipOf(chips: readonly WarehouseChip[], place: Pick<Place, "forwarder" | "warehouse">): WarehouseChip | null {
  const text = norm(place.warehouse);
  const own = text && chips.find((c) => c.code && (norm(c.code) === text || norm(c.name) === text));
  if (own) return own;
  if (!place.forwarder || place.forwarder === "unknown") return null;
  return chips.find((c) => !c.code && c.forwarder === place.forwarder) ?? chips.find((c) => c.key === "other") ?? null;
}

/** 复用以前的商品时带来的仓库：登记过的就选那一格；没登记过的照原来写的，转运商一起带上。 */
export function reusedPlace(chips: readonly WarehouseChip[], p: { forwarder: string | null; warehouse: string }, now: Place): Place {
  const own = chipOf(chips, { forwarder: null, warehouse: p.warehouse });
  if (own) return { forwarder: own.forwarder, warehouse: own.code, byHand: false };
  const known = FORWARDER_TABS.find((f) => f.id === p.forwarder)?.id;
  return { forwarder: known ?? (now.forwarder && now.forwarder !== "unknown" ? now.forwarder : "other"), warehouse: p.warehouse, byHand: true };
}
