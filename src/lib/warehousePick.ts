/**
 * 运单详情 · 选择仓库（v2.52.0，Stitch「运单详情 · 选择仓库 / 已更换仓库」）。
 *
 * 右栏「收发路线」里的始发仓库可以下拉改成别的仓：服务商仓和自定义仓分两组，能搜索，
 * 每个仓写在仓几票；关联的转运商和本单不同的标出来；停用的仓库列在最后、不能选。
 * 只改本单记录的仓库（package_forwarding.warehouse），不影响承运商轨迹。
 */
import type { ForwarderId, PackageForwarding } from "./forwardingApi.ts";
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
