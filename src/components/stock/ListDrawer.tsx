import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ListUnitsResult, StockUnitView } from "../../../shared/contracts/stock.ts";
import { groupBy, nameKey, skuPrefix } from "../../../shared/domain/stock.ts";
import { copyText } from "../../lib/aboutApi.ts";
import { CHANNELS_KEY, fetchChannels, listUnits } from "../../lib/stockApi.ts";
import { Drawer, Thumb, yuan } from "./parts.tsx";

/** 上架：同款共用一个商家编码。选了几款就每款填一个价；已上架的再打开就是改价、改渠道。 */
export function ListDrawer({ units, onClose, onDone, onEdited }: { units: StockUnitView[]; onClose: () => void; onDone: (listed: number) => void; /** 本来就在卖的，只改了价或渠道：编码没变，不用再看一遍 */ onEdited: (n: number) => void }) {
  const groups = groupBy(units, (u) => `${skuPrefix(u.platform)}|${nameKey(u.name)}`);
  const channels = useQuery({ queryKey: CHANNELS_KEY, queryFn: fetchChannels, staleTime: 60_000 });
  const usable = (channels.data ?? []).filter((c) => !c.disabled);
  const [prices, setPrices] = useState(() => groups.map((g) => g[0]!.listPrice ?? ""));
  const [chosen, setChosen] = useState<string[] | null>(() => (units[0]!.channelIds.length ? units[0]!.channelIds : null));
  const channelIds = chosen ?? [];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [made, setMade] = useState<ListUnitsResult["listings"]>([]);
  const [copied, setCopied] = useState("");
  const editing = units.every((u) => u.saleState === "listed");

  async function submit() {
    if (prices.some((p) => p.trim() && !/^\d{1,9}(\.\d{1,2})?$/.test(p.trim()))) return setError("挂牌价要是数字，最多 2 位小数");
    setBusy(true);
    setError("");
    try {
      const out: ListUnitsResult["listings"] = [];
      for (const [i, g] of groups.entries()) out.push(...(await listUnits({ unitIds: g.map((u) => u.id), price: prices[i]!.trim() || null, channelIds })).listings);
      if (editing) return onEdited(units.length);
      setMade(out);
      onDone(units.length);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  if (made.length) {
    return (
      <Drawer title="已上架" onClose={onClose} foot={<button type="button" className="btn-primary" onClick={onClose}>完成</button>}>
        <p className="od-muted">在平台发布商品时，把商家编码填进去；以后导入订单表格就能自动对上。闲鱼没有这个栏目，导入时手选。</p>
        <ul className="trade-picked" aria-label="商家编码">
          {made.map((l) => (
            <li key={l.id}>
              <span><strong><code>{l.sku}</code></strong><small>{l.title}（{l.units} 件）</small></span>
              <button type="button" className="btn-secondary btn-sm" onClick={() => void copyText(l.sku).then((ok) => setCopied(ok === false ? "" : l.sku))}>{copied === l.sku ? "已复制" : "复制编码"}</button>
            </li>
          ))}
        </ul>
      </Drawer>
    );
  }
  return (
    <Drawer title={editing ? "改挂牌价和渠道" : `上架 ${units.length} 件`} onClose={onClose} busy={busy} error={error} foot={<button type="submit" form="trade-list" className="btn-primary" disabled={busy}>{busy ? "保存中…" : editing ? "保存" : "确认上架"}</button>}>
      <form id="trade-list" className="trade-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <fieldset className="trade-channels">
          <legend>挂在哪些渠道（可多选）</legend>
          <div className="wh-seg">
            {usable.map((c) => <button key={c.id} type="button" aria-pressed={channelIds.includes(c.id)} onClick={() => setChosen(channelIds.includes(c.id) ? channelIds.filter((x) => x !== c.id) : [...channelIds, c.id])}>{c.name}</button>)}
          </div>
        </fieldset>
        <ul className="trade-picked" aria-label="要上架的商品">
          {groups.map((g, i) => {
            const u = g[0]!;
            const known = g.map((x) => x.cost?.total).filter((c) => c != null);
            return (
              <li key={u.id}>
                <Thumb src={u.thumb} name={u.name} />
                <span><strong>{u.name}</strong><small>{[`${g.length} 件`, u.sku ? `编码 ${u.sku}` : "编码自动生成", known.length ? `成本约 ${yuan(String(Math.max(...known.map(Number))))}` : ""].filter(Boolean).join(" · ")}</small></span>
                <label className="trade-inline"><span className="visually-hidden">{u.name} 的挂牌价</span><input inputMode="decimal" autoComplete="off" placeholder="挂牌价" value={prices[i]} onChange={(e) => setPrices(prices.map((p, k) => (k === i ? e.target.value : p)))} /></label>
              </li>
            );
          })}
        </ul>
      </form>
    </Drawer>
  );
}
