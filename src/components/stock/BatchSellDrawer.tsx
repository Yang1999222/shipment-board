/** 分别卖出：一行一件，各填各的卖价，一次保存，每件各是一笔。从库存页勾选进来，或从首页把在手没卖的全部列出来补记。 */
import { useQuery } from "@tanstack/react-query";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { SoldState } from "../../../shared/contracts/stock.ts";
import { orderDayText } from "../../../shared/domain/orderDayText.ts";
import { groupForSale, readSellLine, type SellField, type SellGroup, type SellLine, type SellRowDraft } from "../../../shared/domain/batchSell.ts";
import { centsText } from "../../../shared/domain/costing.ts";
import { PLACE_LABEL } from "../../../shared/domain/stock.ts";
import { todayBeijing } from "../../lib/costText.ts";
import { defaultChannel, lastChannel, rememberChannel } from "../../lib/sellChannel.ts";
import { dropSold, setSellRow, setSellShared, useSellDrafts, type SellMode } from "../../lib/sellDrafts.ts";
import { batchFail, CHANNELS_KEY, fetchChannels, fetchSellable, SELLABLE_KEY, sellBatch } from "../../lib/stockApi.ts";
import { Drawer, Profit, Thumb, yuan } from "./parts.tsx";

const MAX = 200;
const STATES: [SoldState, string][] = [["unshipped", "还没发货"], ["shipped", "已经发货"], ["done", "已经交易成功"]];
const EMPTY: SellRowDraft = { price: "", fee: "", ship: "" };

export function BatchSellDrawer({ unitIds, full, onClose, onDone }: {
  /** 不给 = 补记：列出在手没卖的全部 */
  unitIds?: string[];
  /** 帮手 = false：没有「已经交易成功」 */
  full: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const mode: SellMode = unitIds ? "picked" : "backfill";
  const q = useQuery({ queryKey: SELLABLE_KEY, queryFn: fetchSellable, refetchOnMount: "always" });
  const channels = useQuery({ queryKey: CHANNELS_KEY, queryFn: fetchChannels, staleTime: 60_000 });
  const drafts = useSellDrafts();
  const [checked, setChecked] = useState(false);
  const [failed, setFailed] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  const listRef = useRef<HTMLUListElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const dayRef = useRef<HTMLInputElement>(null);

  const wanted = unitIds && new Set(unitIds);
  const units = (q.data ?? []).filter((u) => (wanted ? wanted.has(u.id) : u.place === "inhand"));
  const missing = q.data && unitIds ? unitIds.length - units.length : 0;
  const groups = groupForSale(units);
  const usable = (channels.data ?? []).filter((c) => !c.disabled);
  const shared = drafts.shared[mode] ?? {};
  const channel = usable.find((c) => c.id === shared.channelId) ?? defaultChannel(usable, units, lastChannel());
  const state = shared.state ?? (unitIds ? "unshipped" : full ? "done" : "shipped");
  // 补记的多半不是今天卖的：不替用户填，免得算错月份
  const day = shared.day ?? (unitIds ? todayBeijing() : "");
  const shipped = state !== "unshipped";
  const lines = groups.map((g) => ({ g, line: readSellLine(g, drafts.rows[g.key], { shipped, feeRate: channel?.feeRate, allByDefault: Boolean(unitIds) }) }));
  const ok = lines.flatMap(({ g, line }) => (line.kind === "ok" ? [{ g, line }] : []));
  const bad = lines.filter(({ line }) => line.kind === "bad");
  const pieces = ok.reduce((n, { line }) => n + line.units.length, 0);
  const revenue = ok.reduce((n, { line }) => n + line.price * line.units.length, 0);
  const profit = ok.reduce((n, { line }) => n + line.profit, 0);
  const costed = ok.reduce((n, { line }) => n + line.costed, 0);
  const showCost = units.some((u) => u.cost !== undefined);

  const onEnter = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    const boxes = [...listRef.current!.querySelectorAll("input")];
    // 手续费会自动算，回车跳过它；要改就直接点
    const next = boxes.slice(boxes.indexOf(e.target) + 1).find((b) => b.dataset.field !== "fee");
    if (next) next.select();
    else saveRef.current?.focus();
  };
  const goTo = (key: string, field: SellField) => [...(listRef.current?.querySelectorAll("input") ?? [])].find((b) => b.dataset.row === key && b.dataset.field === field)?.focus();

  const save = async () => {
    if (sending.current) return;
    setError("");
    setFailed("");
    if (!channel) return setError("还没有渠道，先到「设置 → 销售渠道」加一个");
    if (!day) {
      // 列表长，日期框在最上面，跳过去
      dayRef.current?.focus();
      return setError("先选哪天卖的。不同日子卖的，分几次保存");
    }
    const wrong = bad[0];
    if (wrong?.line.kind === "bad") {
      setChecked(true);
      setError(`有 ${bad.length} 行要改一下再保存`);
      return goTo(wrong.g.key, wrong.line.field);
    }
    if (pieces > MAX) return setError(`一次最多记 ${MAX} 件，现在填了 ${pieces} 件，先清掉一部分的卖价，分两次保存`);
    sending.current = true;
    setBusy(true);
    try {
      const sales = await sellBatch({
        channelId: channel.id, soldDay: day, state,
        rows: ok.flatMap(({ line }) => line.units.map((u) => ({
          unitId: u.id, price: centsText(line.price)!, ...(line.feeTyped ? { platformFee: centsText(line.fee)! } : {}), ...(shipped ? { shippingFee: centsText(line.ship)! } : {}),
        }))),
      });
      rememberChannel(channel.id);
      dropSold(mode, ok.map(({ g }) => g.key));
      const left = units.length - sales.length;
      onDone([`已记 ${sales.length} 笔卖出`, left ? `还有 ${left} 件没记` : ""].filter(Boolean).join("，"));
    } catch (e) {
      const f = batchFail(e);
      const at = groups.find((g) => g.units.some((u) => u.id === f?.unitId));
      if (f?.reason) {
        // 多半是别处刚卖掉或删了：读最新的，去掉的行不再占着
        await q.refetch();
        setFailed(at?.key ?? "");
        const why = f.reason.replace(/，?刷新后再选。?$|。$/g, "");
        setError(`${at && !why.includes("「") ? `「${at.units[0]!.name.slice(0, 30)}」：` : ""}${why}。这次一笔都没有记，列表已经换成最新的，看一下再保存。`);
      } else setError(`${(e as Error).message}。填的内容还在，不确定有没有记上就先看一眼「卖出」页。`.replace("。。", "。"));
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <Drawer
      title={unitIds ? "分别卖出" : "补记已经卖掉的"}
      sub={groups.length ? <span>{unitIds ? `${units.length} 件，各填各的卖价，每件各记一笔` : `在手没卖的 ${units.length} 件都在这里，只填卖掉的，空着的不会动`}</span> : undefined}
      onClose={onClose}
      busy={busy}
      foot={<>
        {/* 几十行时列表很长，提示放在底部才看得到 */}
        {error ? <p className="form-msg form-msg-error sell-error" role="alert">{error}</p> : null}
        <p className="trade-foot-sum">
          <span>{pieces} 件，共 {yuan(centsText(revenue))}</span>
          {!pieces ? <small>填了卖价的才会保存</small> : showCost ? <small>{!costed ? "没填成本，利润先不算" : <>{state === "done" ? "利润" : "预计利润"} <Profit value={centsText(profit)} />{pieces > costed ? `，另有 ${pieces - costed} 件没填成本，先不算` : ""}</>}</small> : null}
        </p>
        <button ref={saveRef} type="button" className="btn-primary" disabled={busy || !(ok.length || bad.length)} onClick={() => void save()}>{busy ? "正在保存…" : pieces ? `保存 ${pieces} 笔` : "保存"}</button>
      </>}
    >
      <div className="trade-form">
        {missing > 0 ? <p className="form-msg form-msg-warn" role="status">勾选的有 {missing} 件已经卖出、出库或删掉了，没列出来。</p> : null}
        {q.error ? <p className="form-msg form-msg-error" role="alert">{(q.error as Error).message}</p> : null}
        {q.isLoading ? <p className="field-hint">正在读库存…</p> : null}
        {groups.length ? (
          <>
            <Seg legend="渠道" options={usable.map((c) => [c.id, c.name])} value={channel?.id} busy={busy} onPick={(channelId) => setSellShared(mode, { channelId })}>
              {channels.error ? <p className="form-msg form-msg-error">{(channels.error as Error).message}</p> : null}
              {channel && channel.feeRate == null ? <p className="field-hint">「{channel.name}」没设手续费率，空着的手续费按 0 算。</p> : null}
            </Seg>
            <Seg legend="卖到哪一步了" options={full ? STATES : STATES.slice(0, 2)} value={state} busy={busy} onPick={(v) => setSellShared(mode, { state: v as SoldState })}>
              {shipped ? null : <p className="field-hint">会留在「待发货」里，发货时再填运费。</p>}
            </Seg>
            <label className="field sell-day"><span>哪天卖的（整批一样，不同日子的分几次保存）</span><input ref={dayRef} type="date" value={day} max={todayBeijing()} disabled={busy} aria-invalid={(Boolean(error) && !day) || undefined} onChange={(e) => { setError(""); setSellShared(mode, { day: e.target.value }); }} /></label>
          </>
        ) : null}
        <ul ref={listRef} className="trade-picked" aria-label="要记卖出的货" onKeyDown={onEnter} onInput={() => error && setError("")}>
          {lines.map(({ g, line }) => (
            <SellRow key={g.key} group={g} line={line} draft={drafts.rows[g.key] ?? EMPTY} all={Boolean(unitIds)} shipped={shipped} checked={checked} failed={failed === g.key} busy={busy} showCost={showCost} />
          ))}
        </ul>
        {q.data && !groups.length ? <p className="trade-empty">{unitIds ? "勾选的都已经不在库存里了。" : "在手的货都已经卖出了。"}</p> : null}
      </div>
    </Drawer>
  );
}

function Seg({ legend, options, value, busy, onPick, children }: { legend: string; options: [string, string][]; value?: string; busy: boolean; onPick: (v: string) => void; children?: ReactNode }) {
  return (
    <fieldset className="trade-channels" disabled={busy}>
      <legend>{legend}</legend>
      <div className="wh-seg">{options.map(([v, t]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onPick(v)}>{t}</button>)}</div>
      {children}
    </fieldset>
  );
}

function SellRow({ group: g, line, draft: d, all, shipped, checked, failed, busy, showCost }: {
  group: SellGroup; line: SellLine; draft: SellRowDraft; all: boolean; shipped: boolean; checked: boolean; failed: boolean; busy: boolean; showCost: boolean;
}) {
  const u = g.units[0]!;
  const n = g.units.length;
  const wrong = checked && line.kind === "bad" ? line : null;
  const note = `sell-note-${u.id}`;
  const each = n > 1 ? "每件" : "";
  const box = (field: SellField, label: string, value: string, placeholder?: string) => (
    <label key={field}>
      <span>{label}</span>
      <input
        data-row={g.key} data-field={field} aria-label={`${u.name} ${label}`} aria-invalid={wrong?.field === field || undefined} aria-describedby={wrong ? note : undefined}
        inputMode={field === "count" ? "numeric" : "decimal"} enterKeyHint="next" autoComplete="off" placeholder={placeholder} value={value} disabled={busy}
        onChange={(e) => setSellRow(g.key, { [field]: e.target.value })}
      />
    </label>
  );
  const places = [...new Set(g.units.map((x) => x.place))].filter((p) => p !== "inhand").map((p) => PLACE_LABEL[p]);
  const sum = line.kind === "ok" ? sumText(line, showCost) : null;
  return (
    <li className="price-row sell-row" data-choose={failed || undefined}>
      <Thumb src={u.thumb} name={u.name} />
      <span>
        <strong>{u.name}</strong>
        <small>{[u.platform, orderDayText(u.orderedDay, u.dayRecorded), n > 1 ? `${n} 件` : u.of > 1 ? `第 ${u.seq} / ${u.of} 件` : "", places.length ? `还${places.join("、")}` : "", u.listPrice ? `挂牌 ${yuan(u.listPrice)}` : ""].filter(Boolean).join(" · ")}</small>
      </span>
      <span className="sell-boxes">
        {n > 1 ? box("count", `卖了几件`, d.count ?? (all ? String(n) : ""), `共 ${n}`) : null}
        {box("price", `${each}卖价`, d.price)}
        {box("fee", `${each}手续费`, d.fee, line.kind === "ok" && !line.feeTyped ? centsText(line.fee)! : "自动算")}
        {shipped ? box("ship", `${each}运费`, d.ship, "0") : null}
      </span>
      {wrong ? <small id={note} className="price-wrong">{wrong.message}</small> : sum ? <small>{sum}</small> : null}
    </li>
  );
}

function sumText(l: Extract<SellLine, { kind: "ok" }>, showCost: boolean): ReactNode {
  const n = l.units.length;
  const head = n > 1 ? `${n} 件共 ${yuan(centsText(l.price * n))}` : "";
  if (!showCost) return head || null;
  return <>{head ? `${head}，` : ""}{l.costed ? <>利润 <Profit value={centsText(l.profit)} />{n > l.costed ? `（${n - l.costed} 件没填成本，先不算）` : ""}</> : "没填成本，利润先不算"}</>;
}
