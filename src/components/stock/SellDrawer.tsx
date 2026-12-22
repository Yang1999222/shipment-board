import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { SaleView, SellBody, StockUnitView } from "../../../shared/contracts/stock.ts";
import { centsText, feeFromRate, saleProfit, toCents } from "../../../shared/domain/costing.ts";
import { CHANNELS_KEY, fetchChannels, sellUnits } from "../../lib/stockApi.ts";
import { defaultChannel } from "../../lib/sellChannel.ts";
import { todayBeijing } from "../../lib/costText.ts";
import { Drawer, Profit, Thumb, yuan } from "./parts.tsx";
import { UnitPicker } from "./UnitPicker.tsx";

const LAST_CHANNEL = "wuliu.sell.channel";
const remembered = () => {
  try {
    return window.localStorage.getItem(LAST_CHANNEL) ?? "";
  } catch {
    return "";
  }
};

/** 记一笔卖出：选件 → 渠道 → 成交价，手续费按渠道费率自动填；手机上一屏完成。 */
export function SellDrawer({ units: initial, onClose, onDone }: { units: StockUnitView[]; onClose: () => void; onDone: (sale: SaleView) => void }) {
  const [units, setUnits] = useState(initial);
  const [picking, setPicking] = useState(!initial.length);
  const channels = useQuery({ queryKey: CHANNELS_KEY, queryFn: fetchChannels, staleTime: 60_000 });
  const usable = (channels.data ?? []).filter((c) => !c.disabled);
  const [picked, setPicked] = useState("");
  const channel = usable.find((c) => c.id === picked) ?? defaultChannel(usable, units, remembered());
  const listed = initial.length && initial.every((u) => u.listPrice) ? centsText(initial.reduce((a, u) => a + toCents(u.listPrice)!, 0))! : "";
  const [price, setPrice] = useState(listed);
  const [fee, setFee] = useState<string | null>(null);
  const [shipped, setShipped] = useState(false);
  const [shipFee, setShipFee] = useState("");
  const [day, setDay] = useState(todayBeijing);
  const [orderNo, setOrderNo] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const priceC = toCents(price);
  const autoFee = priceC == null ? "" : centsText(feeFromRate(priceC, channel?.feeRate))!;
  const feeC = toCents(fee ?? autoFee) ?? 0;
  const shipC = shipped ? (toCents(shipFee) ?? 0) : 0;
  const showCost = units.some((u) => u.cost !== undefined);
  const costs = units.map((u) => toCents(u.cost?.total));
  const costSum = costs.some((c) => c == null) ? null : costs.reduce<number>((a, c) => a + c!, 0);
  const profit = priceC == null || !units.length ? null : saleProfit({ status: "expected", price: priceC, platformFee: feeC, shippingFee: shipC, costs });
  const waiting = units.some((u) => u.place !== "inhand");

  async function submit() {
    if (!units.length) return setError("先选要卖出的件");
    if (!channel) return setError("还没有渠道，先到「设置 → 销售渠道」加一个");
    if (priceC == null) return setError("请填成交价");
    setBusy(true);
    setError("");
    const body: SellBody = {
      unitIds: units.map((u) => u.id), channelId: channel.id, price, soldDay: day,
      ...(fee === null ? {} : { platformFee: fee || "0" }), ...(orderNo.trim() ? { externalOrderNo: orderNo.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}),
      ...(shipped ? { shippingFee: shipFee || "0", shippedDay: todayBeijing() } : {}),
    };
    try {
      const sale = await sellUnits(body);
      try {
        window.localStorage.setItem(LAST_CHANNEL, channel.id);
      } catch {
        /* 记不住就下次再选 */
      }
      onDone(sale);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Drawer
      title={units.length > 1 ? `组合卖出 ${units.length} 件` : "记一笔卖出"}
      onClose={onClose}
      busy={busy}
      foot={
        <>
          {showCost ? (
            <p className="trade-foot-sum">
              <span>预计利润 <Profit value={centsText(profit)} /></span>
              <small>{costSum == null ? "有件没填成本，利润先不算" : `成本 ${yuan(centsText(costSum))}，手续费 ${yuan(centsText(feeC))}${shipC ? `，运费 ${yuan(centsText(shipC))}` : ""}`}</small>
            </p>
          ) : null}
          <button type="submit" form="trade-sell" className="btn-primary" disabled={busy}>{busy ? "保存中…" : "确认卖出"}</button>
        </>
      }
    >
      <form id="trade-sell" className="trade-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {picking ? (
          <UnitPicker picked={units} onChange={setUnits} />
        ) : (
          <ul className="trade-picked" aria-label="这一笔卖出的件">
            {units.map((u) => (
              <li key={u.id}>
                <Thumb src={u.thumb} name={u.name} />
                <span><strong>{u.name}</strong><small>{[u.sku, u.of > 1 ? `第 ${u.seq} / ${u.of} 件` : ""].filter(Boolean).join(" · ")}</small></span>
                {units.length > 1 ? <button type="button" className="od-link" onClick={() => setUnits(units.filter((x) => x.id !== u.id))}>去掉</button> : null}
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="od-link trade-left" onClick={() => setPicking(!picking)}>{picking ? `选好了（${units.length} 件）` : "再加一件一起卖"}</button>

        <fieldset className="trade-channels">
          <legend>渠道</legend>
          <div className="wh-seg">
            {usable.map((c) => <button key={c.id} type="button" aria-pressed={channel?.id === c.id} onClick={() => { setPicked(c.id); setFee(null); }}>{c.name}</button>)}
          </div>
          {channels.error ? <p className="form-msg form-msg-error">{(channels.error as Error).message}</p> : null}
        </fieldset>

        <div className="trade-two">
          <label className="field"><span>成交价（元）{units.length > 1 ? "，整组" : ""}</span><input inputMode="decimal" autoComplete="off" value={price} onChange={(e) => setPrice(e.target.value)} required /></label>
          <label className="field"><span>平台手续费（元）</span><input inputMode="decimal" autoComplete="off" value={fee ?? autoFee} onChange={(e) => setFee(e.target.value)} /></label>
        </div>
        {channel && channel.feeRate == null && fee === null ? <p className="field-hint">「{channel.name}」没设手续费率，先按 0 算；可以直接改，或在「设置 → 销售渠道」里设一次。</p> : null}

        <label className="trade-check"><input type="checkbox" className="ledger-check" checked={shipped} onChange={(e) => setShipped(e.target.checked)} /><span>已经发货了{waiting ? "（有件还没到手）" : ""}</span></label>
        {shipped ? <label className="field"><span>发货运费（元）</span><input inputMode="decimal" autoComplete="off" value={shipFee} placeholder="0" onChange={(e) => setShipFee(e.target.value)} /></label> : <p className="field-hint">没发货的会留在「待发货」里，发货时再填运费。</p>}

        <details className="trade-more">
          <summary>日期、平台订单号、备注</summary>
          <div className="trade-two">
            <label className="field"><span>成交日期</span><input type="date" value={day} max={todayBeijing()} onChange={(e) => setDay(e.target.value)} /></label>
            <label className="field"><span>平台订单号</span><input value={orderNo} autoComplete="off" onChange={(e) => setOrderNo(e.target.value)} /></label>
          </div>
          <label className="field"><span>备注</span><input value={note} onChange={(e) => setNote(e.target.value)} /></label>
        </details>
        {error ? <p className="form-msg form-msg-error" role="alert">{error}</p> : null}
      </form>
    </Drawer>
  );
}
