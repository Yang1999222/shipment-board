import { useState } from "react";
import type { SaleView } from "../../../shared/contracts/stock.ts";
import { todayBeijing } from "../../lib/costText.ts";
import { cancelSale, patchSale, realizeSale, returnSale } from "../../lib/stockApi.ts";
import type { TradeActions } from "./useTrade.tsx";
import { Drawer, Profit, SaleChip, Thumb, yuan } from "./parts.tsx";

/** 一笔卖出：利润怎么算的；改、发货、取消、退货退回、交易成功。 */
export function SaleDrawer({ sale: initial, trade, onClose }: { sale: SaleView; trade: TradeActions; onClose: () => void }) {
  const [s, setS] = useState(initial);
  const [mode, setMode] = useState<"view" | "edit" | "return" | "cancel">("view");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [f, setF] = useState({ price: s.price, platformFee: s.platformFee, shippingFee: s.shippingFee, soldDay: s.soldDay, externalOrderNo: s.externalOrderNo ?? "", note: s.note ?? "" });
  const [check, setCheck] = useState(true);
  const live = s.status === "expected" || s.status === "realized";

  async function run(job: () => Promise<SaleView>, done: string) {
    setBusy(true);
    setError("");
    try {
      const next = await job();
      setS(next);
      setF({ price: next.price, platformFee: next.platformFee, shippingFee: next.shippingFee, soldDay: next.soldDay, externalOrderNo: next.externalOrderNo ?? "", note: next.note ?? "" });
      setMode("view");
      trade.changed(done);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }
  const money = (k: "price" | "platformFee" | "shippingFee", label: string) => <label className="field"><span>{label}</span><input inputMode="decimal" autoComplete="off" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;

  const foot =
    mode === "edit" ? (
      <><button type="button" className="btn-ghost" disabled={busy} onClick={() => setMode("view")}>不改了</button><button type="button" className="btn-primary" disabled={busy} onClick={() => void run(() => patchSale(s.id, { rowVersion: s.rowVersion, ...f }), "已保存")}>保存</button></>
    ) : mode === "return" ? (
      <><button type="button" className="btn-ghost" disabled={busy} onClick={() => setMode("view")}>返回</button><button type="button" className="btn-primary" disabled={busy} onClick={() => void run(() => returnSale(s.id, { platformFee: f.platformFee || "0", shippingFee: f.shippingFee || "0", needsCheck: check }), "货已退回库存")}>货收到了，退回库存</button></>
    ) : mode === "cancel" ? (
      <><button type="button" className="btn-ghost" disabled={busy} onClick={() => setMode("view")}>返回</button><button type="button" className="btn-danger" disabled={busy} onClick={() => void run(() => cancelSale(s.id), "已取消卖出")}>确认取消卖出</button></>
    ) : live ? (
      <>
        <button type="button" className="btn-ghost" onClick={() => setMode("edit")}>修改</button>
        {s.shippedDay ? <button type="button" className="btn-secondary" onClick={() => setMode("return")}>退货退回</button> : <button type="button" className="btn-secondary" onClick={() => setMode("cancel")}>取消卖出</button>}
        {!s.shippedDay ? <button type="button" className="btn-primary" onClick={() => trade.open({ kind: "ship", sales: [s] })}>记发货</button> : trade.full && s.status === "expected" ? <button type="button" className="btn-primary" disabled={busy} onClick={() => void run(() => realizeSale(s.id), "已记成交易成功")}>交易成功</button> : null}
      </>
    ) : null;

  return (
    <Drawer title={s.units.length > 1 ? `组合卖出 ${s.units.length} 件` : "卖出"} sub={<><span>{[s.channel?.name, `${s.soldDay} 成交`, s.source === "import" ? "表格导入" : ""].filter(Boolean).join(" · ")}</span><SaleChip status={s.status} shipped={Boolean(s.shippedDay)} /></>} onClose={onClose} busy={busy} foot={foot}>
      <ul className="trade-picked" aria-label="卖出的件">
        {s.units.map((u) => (
          <li key={u.id}>
            <Thumb src={u.thumb} name={u.name} />
            <span><button type="button" className="od-link trade-left" onClick={() => trade.open({ kind: "unit", id: u.id })}>{u.name}</button><small>{[u.sku, u.place !== "inhand" ? "还没到手" : "", u.cost !== undefined ? `成本 ${yuan(u.cost?.total)}` : ""].filter(Boolean).join(" · ")}</small></span>
          </li>
        ))}
      </ul>
      {mode === "edit" ? (
        <div className="trade-form">
          <div className="trade-two">{money("price", "成交价（元）")}{money("platformFee", "平台手续费（元）")}</div>
          <div className="trade-two">{money("shippingFee", "发货运费（元）")}<label className="field"><span>成交日期</span><input type="date" value={f.soldDay} max={todayBeijing()} onChange={(e) => setF({ ...f, soldDay: e.target.value })} /></label></div>
          <label className="field"><span>平台订单号</span><input value={f.externalOrderNo} onChange={(e) => setF({ ...f, externalOrderNo: e.target.value })} /></label>
          <label className="field"><span>备注</span><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
        </div>
      ) : mode === "return" ? (
        <div className="trade-form">
          <p className="od-muted">货回到「在手」，可以再上架。手续费和运费只填退不回来的部分，会记成这笔的亏损。</p>
          <div className="trade-two">{money("platformFee", "退不回的手续费（元）")}{money("shippingFee", "退不回的运费（元）")}</div>
          <label className="trade-check"><input type="checkbox" className="ledger-check" checked={check} onChange={(e) => setCheck(e.target.checked)} /><span>标记「需验货」，验好再上架</span></label>
        </div>
      ) : mode === "cancel" ? (
        <p className="form-msg form-msg-warn">还没发货：取消后件回到「未上架」，这笔不计盈亏。</p>
      ) : (
        <ul className="trade-lines">
          <li><span><strong>成交价</strong></span><b>{s.status === "returned" ? <del>{yuan(s.price)}</del> : yuan(s.price)}</b></li>
          <li><span><strong>平台手续费</strong></span><b>−{yuan(s.platformFee)}</b></li>
          <li><span><strong>发货运费</strong><small>{s.shippedDay ? `${s.shippedDay} 发货` : "还没发货"}</small></span><b>−{yuan(s.shippingFee)}</b></li>
          {s.costTotal !== undefined ? <li><span><strong>成本</strong><small>{s.status === "returned" ? "货退回来了，不算" : s.costTotal == null ? "有件没填成本，利润先不算" : ""}</small></span><b>{s.status === "returned" ? "—" : `−${yuan(s.costTotal)}`}</b></li> : null}
          {s.profit !== undefined ? <li className="trade-lines-total"><span><strong>{s.status === "realized" ? "已实现利润" : s.status === "expected" ? "预计利润" : "盈亏"}</strong></span><b><Profit value={s.profit} /></b></li> : null}
        </ul>
      )}
      {mode === "view" && (s.externalOrderNo || s.note) ? <p className="od-note">{[s.externalOrderNo ? `平台订单号 ${s.externalOrderNo}` : "", s.note].filter(Boolean).join(" · ")}</p> : null}
      {error ? <p className="form-msg form-msg-error" role="alert">{error}</p> : null}
    </Drawer>
  );
}
