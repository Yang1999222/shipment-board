import { useMemo, useState } from "react";
import { SearchPick } from "./SearchPick.tsx";
import { putOrderAllocations } from "../lib/allocationsApi.ts";
import {
  fetchServerOrderDetail,
  type ApiOrder,
} from "../lib/ordersApi.ts";

type ItemOpt = { id: string; name: string; quantity: number };
type PkgOpt = { id: string; label: string };
type Row = { orderItemId: string; packageId: string; quantity: number };

function orderLabel(o: ApiOrder): string {
  const no = o.orderNo || o.id.slice(0, 8);
  const item = o.items?.[0]?.name;
  return item ? `${o.platform} · ${no} · ${item}` : `${o.platform} · ${no}`;
}

/**
 * Pick a server order, then assign item quantities to packages via dropdowns.
 */
export function AllocationTools({
  apiOnline,
  orders = [],
  preferredOrderId,
  onChanged,
}: {
  apiOnline: boolean;
  orders?: ApiOrder[];
  preferredOrderId?: string | null;
  onChanged?: () => void | Promise<void>;
}) {
  const [orderId, setOrderId] = useState(preferredOrderId || "");
  const [items, setItems] = useState<ItemOpt[]>([]);
  const [pkgs, setPkgs] = useState<PkgOpt[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const orderOptions = useMemo(() => orders.map((o) => ({ id: o.id, label: orderLabel(o) })), [orders]);

  // A newly opened order (from 运单详情) becomes the selection.
  const [seenPreferred, setSeenPreferred] = useState(preferredOrderId);
  if (preferredOrderId !== seenPreferred) {
    setSeenPreferred(preferredOrderId);
    if (preferredOrderId) setOrderId(preferredOrderId);
  }

  if (!apiOnline) return null;

  async function loadOrder(id = orderId.trim()) {
    if (!id) {
      setMsg("请先选择订单");
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      const detail = await fetchServerOrderDetail(id);
      if (!detail) {
        setMsg("订单不存在或加载失败");
        setItems([]);
        setPkgs([]);
        setRows([]);
        return;
      }
      const nextItems: ItemOpt[] = (detail.items || []).map(
        (it: { id?: string; name?: string; quantity?: number }) => ({
          id: String(it.id || ""),
          name: String(it.name || "未命名"),
          quantity: Number(it.quantity) || 1,
        }),
      );
      const nextPkgs: PkgOpt[] = (detail.packages || []).map((p) => ({
        id: p.id,
        label: `${p.trackingNo || "无单号"} · ${p.stage}`,
      }));
      setItems(nextItems);
      setPkgs(nextPkgs);
      setRows(
        nextItems[0] && nextPkgs[0]
          ? [
              {
                orderItemId: nextItems[0].id,
                packageId: nextPkgs[0].id,
                quantity: 1,
              },
            ]
          : [],
      );
      setMsg(
        nextItems.length && nextPkgs.length
          ? `已加载 ${nextItems.length} 明细 / ${nextPkgs.length} 包裹`
          : "订单缺少明细或包裹，无法分配",
      );
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setMsg("");
    try {
      const allocations = rows.filter(
        (r) => r.orderItemId && r.packageId && Number(r.quantity) > 0,
      );
      if (!allocations.length) {
        setMsg("请至少保留一行有效分配");
        return;
      }
      const result = await putOrderAllocations(orderId.trim(), allocations);
      if (!result.ok) {
        setMsg(result.message || "保存失败");
        return;
      }
      setMsg(
        result.status
          ? `已保存分配；订单状态「${result.status}」`
          : "已保存分配",
      );
      await onChanged?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="audit-bar" aria-label="商品分配工具">
      <p>商品 ↔ 包裹分配（§5.2）</p>
      <div className="fulfillment-confirm">
        {orders.length ? (
          <SearchPick
            label="订单"
            options={orderOptions}
            selected={orderId ? [orderId] : []}
            onChange={(ids) => setOrderId(ids[0] ?? "")}
            disabled={busy}
            placeholder="输入订单号、平台或商品搜索"
          />
        ) : (
        <label>
          订单
          {(
            <input
              value={orderId}
              onChange={(e) => setOrderId(e.target.value)}
              disabled={busy}
              placeholder="uuid"
            />
          )}
        </label>
        )}
        <button
          type="button"
          className="btn-complete"
          disabled={busy || !orderId.trim()}
          onClick={() => void loadOrder()}
        >
          加载明细/包裹
        </button>
        {rows.map((row, idx) => (
          <div key={idx} className="fulfillment-confirm">
            <label>
              明细
              <select
                value={row.orderItemId}
                disabled={busy || !items.length}
                onChange={(e) => {
                  const next = [...rows];
                  next[idx] = { ...row, orderItemId: e.target.value };
                  setRows(next);
                }}
              >
                {items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name} ×{it.quantity}
                  </option>
                ))}
              </select>
            </label>
            <label>
              包裹
              <select
                value={row.packageId}
                disabled={busy || !pkgs.length}
                onChange={(e) => {
                  const next = [...rows];
                  next[idx] = { ...row, packageId: e.target.value };
                  setRows(next);
                }}
              >
                {pkgs.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              数量
              <input
                type="number"
                min={1}
                value={row.quantity}
                disabled={busy}
                onChange={(e) => {
                  const next = [...rows];
                  next[idx] = {
                    ...row,
                    quantity: Math.max(1, Number(e.target.value) || 1),
                  };
                  setRows(next);
                }}
              />
            </label>
            <button
              type="button"
              className="btn-complete"
              disabled={busy || rows.length <= 1}
              onClick={() => setRows(rows.filter((_, i) => i !== idx))}
            >
              删除行
            </button>
          </div>
        ))}
        <button
          type="button"
          className="btn-complete"
          disabled={busy || !items.length || !pkgs.length}
          onClick={() =>
            setRows([
              ...rows,
              {
                orderItemId: items[0]!.id,
                packageId: pkgs[0]!.id,
                quantity: 1,
              },
            ])
          }
        >
          加一行
        </button>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || !orderId.trim() || !rows.length}
          onClick={() => void save()}
        >
          {busy ? "提交中…" : "保存分配（替换）"}
        </button>
      </div>
      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}
    </section>
  );
}
