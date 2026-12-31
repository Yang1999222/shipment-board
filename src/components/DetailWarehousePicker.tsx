import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FORWARDING_KEY, fetchForwarding, forwardingFor, saveForwarding } from "../lib/forwardingApi.ts";
import { PARCELS_KEY } from "../lib/parcelsApi.ts";
import { fetchWarehouses, forwarderLabel, packagesByWarehouse, WAREHOUSES_KEY, type Warehouse } from "../lib/warehousesApi.ts";
import { forwarderForPick, originLabel, warehouseChoices, type WarehouseChoice } from "../lib/warehousePick.ts";
import type { Shipment } from "../types.ts";

/**
 * 运单详情 · 收发路线里的「转运商」「始发仓库」两行（v2.52.0，Stitch「运单详情 · 选择仓库」）。
 * 点始发仓库展开下拉：服务商仓 / 自定义仓库两组、搜索、在仓票数、转运商不同的提示、停用的不能选。
 * 只改本单记录的仓库，不影响承运商轨迹。
 */
export function DetailWarehousePicker({
  shipment,
  shipments,
  legOrigin,
  onManage,
  onCreate,
}: {
  shipment: Shipment;
  /** 全部包裹，用来数每个仓的在仓票数 */
  shipments: Shipment[];
  /** 运输段的起点（没记仓库时显示） */
  legOrigin: string | null;
  /** 「管理转运仓库」：打开转运仓库页（带上现在这个仓） */
  onManage?: (warehouseId: string | null) => void;
  /** 「＋ 新建自定义仓库」 */
  onCreate?: () => void;
}) {
  const packageId = shipment.serverPackageId || "";
  const qc = useQueryClient();
  const fwdQ = useQuery({ queryKey: FORWARDING_KEY, queryFn: fetchForwarding, enabled: Boolean(packageId), staleTime: 30_000 });
  const whQ = useQuery({ queryKey: WAREHOUSES_KEY, queryFn: fetchWarehouses, enabled: Boolean(packageId), staleTime: 30_000 });
  const current = forwardingFor(shipment, fwdQ.data);
  const label = originLabel(current, whQ.data, legOrigin);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const [id, list] of packagesByWarehouse(shipments, fwdQ.data, whQ.data)) m.set(id, list.length);
    return m;
  }, [shipments, fwdQ.data, whQ.data]);
  const groups = useMemo(
    () => warehouseChoices(whQ.data, { forwarder: current.forwarder, currentId: label.matched?.id ?? null, counts, search }),
    [whQ.data, current.forwarder, label.matched?.id, counts, search],
  );

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!msg || msg.tone === "error") return;
    const t = window.setTimeout(() => setMsg(null), 4000);
    return () => window.clearTimeout(t);
  }, [msg]);

  async function save(picked: Warehouse | null) {
    if (!packageId) return;
    setBusy(true);
    const r = await saveForwarding(packageId, forwarderForPick(current, picked), picked ? picked.code : "");
    setBusy(false);
    if (!r.ok) {
      setMsg({ text: r.message || "保存失败", tone: "error" });
      return;
    }
    setOpen(false);
    setSearch("");
    setMsg({ text: picked ? `已改成 ${picked.name}（${picked.code}）` : "已清除本单记的仓库", tone: "ok" });
    await Promise.all([qc.invalidateQueries({ queryKey: FORWARDING_KEY }), qc.invalidateQueries({ queryKey: PARCELS_KEY })]);
  }

  const loading = fwdQ.isLoading || whQ.isLoading;
  const failed = fwdQ.isError || whQ.isError;
  const total = groups.provider.length + groups.custom.length;

  const item = (c: WarehouseChoice) => (
    <li key={c.w.id}>
      <button
        type="button"
        className="detail-wh-item"
        aria-pressed={c.current}
        disabled={c.disabled || busy}
        data-off={c.disabled || undefined}
        onClick={() => (c.current ? setOpen(false) : void save(c.w))}
      >
        <span className="detail-wh-item-main">
          <span className="detail-wh-item-name">{c.w.name}</span>
          <span className="detail-wh-item-sub">
            <span className="detail-wh-mono">{c.w.code}</span>
            {[c.w.country, c.w.city].filter(Boolean).length ? ` · ${[c.w.country, c.w.city].filter(Boolean).join(" ")}` : ""}
          </span>
          {c.otherForwarder ? (
            <span className="detail-wh-item-warn">转运商与本单（{forwarderLabel(current.forwarder)}）不同</span>
          ) : null}
        </span>
        <span className="detail-wh-item-side">
          {c.disabled ? <span className="detail-wh-off">已停用</span> : c.inWh ? <span className="tabular-nums">在仓 {c.inWh} 票</span> : null}
          {c.current ? <span className="detail-wh-check" aria-label="当前仓库">✓</span> : null}
        </span>
      </button>
    </li>
  );

  return (
    <>
      <div>
        <dt>转运商</dt>
        <dd>
          {fwdQ.data ? forwarderLabel(current.forwarder) : "—"}
          {fwdQ.data && current.how !== "manual" && current.forwarder !== "other" ? <span className="detail-wh-auto">自动识别</span> : null}
        </dd>
      </div>
      <div className="detail-wh" ref={boxRef}>
        <dt className="detail-wh-dt">
          <span>始发仓库</span>
          {onManage ? (
            <button type="button" className="detail-wh-link" onClick={() => onManage(label.matched?.id ?? null)}>
              管理转运仓库
            </button>
          ) : null}
        </dt>
        <dd>
          <button
            type="button"
            className="detail-wh-current"
            aria-expanded={open}
            aria-controls={`detail-wh-pop-${packageId}`}
            disabled={!packageId || loading || failed}
            onClick={() => setOpen((v) => !v)}
            title={packageId ? "点开改成别的仓库" : undefined}
          >
            <span className="detail-wh-current-text">
              <span>{label.name}</span>
              {label.code ? <span className="detail-wh-mono detail-wh-code">{label.code}</span> : null}
            </span>
            {packageId ? <span className="detail-wh-chev" aria-hidden="true">{open ? "▴" : "▾"}</span> : null}
          </button>
          {failed ? <p className="field-hint">仓库列表没读到，稍后再试</p> : null}
          {msg ? (
            <p className="detail-wh-msg" role="status" data-tone={msg.tone}>
              {msg.text}
            </p>
          ) : null}
          {open ? (
            <div className="detail-wh-pop" id={`detail-wh-pop-${packageId}`} role="group" aria-label="选择货物仓库">
              <div className="detail-wh-pop-head">选择货物仓库</div>
              <input
                ref={searchRef}
                type="search"
                className="detail-wh-search"
                placeholder="搜索仓库名、编码、城市…"
                aria-label="搜索仓库"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <div className="detail-wh-scroll">
                {groups.provider.length ? (
                  <section aria-label="服务商仓">
                    <h4>服务商仓</h4>
                    <ul>{groups.provider.map(item)}</ul>
                  </section>
                ) : null}
                {groups.custom.length ? (
                  <section aria-label="自定义仓库">
                    <h4>自定义仓库</h4>
                    <ul>{groups.custom.map(item)}</ul>
                  </section>
                ) : null}
                {!total ? (
                  <p className="field-hint detail-wh-empty">
                    {search.trim() ? "没有对得上的仓库" : "还没有登记仓库，先新建一个"}
                  </p>
                ) : null}
              </div>
              <div className="detail-wh-pop-foot">
                {onCreate ? (
                  <button type="button" className="detail-wh-link" onClick={onCreate}>
                    ＋ 新建自定义仓库
                  </button>
                ) : null}
                {current.how === "manual" && current.warehouse ? (
                  <button type="button" className="detail-wh-link" disabled={busy} onClick={() => void save(null)}>
                    不记仓库
                  </button>
                ) : null}
              </div>
              <p className="field-hint detail-wh-note">只改本单记录的仓库，不影响承运商轨迹</p>
            </div>
          ) : null}
        </dd>
      </div>
    </>
  );
}
