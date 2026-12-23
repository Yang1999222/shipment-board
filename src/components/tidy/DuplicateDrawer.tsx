/** 重复的订单：同一个订单号记了几张的，对着看，选好哪张留着、哪张合进去，一次合完。一个订单买了几样、分开录的可以都留着。 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { DuplicateGroup } from "../../../shared/contracts/duplicates.ts";
import { chooseInto, defaultChoice, DUPLICATES_KEY, factsOf, fetchDuplicates, keepDuplicates, mergeOrders, mergesOf, mergeSummary, type MergeChoice, type MergeOutcome } from "../../lib/duplicatesApi.ts";
import { TRADE_KEY } from "../../lib/stockApi.ts";
import { Drawer } from "../stock/parts.tsx";

export function DuplicateDrawer({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: DUPLICATES_KEY, queryFn: fetchDuplicates, refetchOnMount: "always" });
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [choices, setChoices] = useState<Record<string, MergeChoice>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  /** 这次打开后合过的，合好的和没合成的都在 */
  const [done, setDone] = useState<MergeOutcome[]>([]);
  const groups = q.data ?? [];
  const choiceOf = (g: DuplicateGroup) => choices[g.key] ?? defaultChoice(g);
  /** 有要合的才算；几张都留着的不用勾 */
  const ready = groups.filter((g) => mergesOf(g, choiceOf(g)).length);
  const picked = ready.filter((g) => !off.has(g.key));
  const good = done.filter((d) => d.ok);
  const noted = good.flatMap((d) => (d.ok ? d.result.notes.map((n) => ({ orderNo: d.orderNo, text: n })) : []));
  const failed = new Map(done.flatMap((d) => (d.ok ? [] : [[d.key, d.message] as const])));
  // 合过几组再关，外面也要刷新
  const leave = () => (good.length ? onDone(mergeSummary(good)) : onClose());

  const merge = async () => {
    setError("");
    setBusy(`正在合并 0 / ${picked.length}…`);
    const now = await mergeOrders(picked.map((group) => ({ group, choice: choiceOf(group) })), (n) => setBusy(`正在合并 ${n} / ${picked.length}…`));
    const all = [...good, ...now];
    if (now.every((x) => x.ok && !x.result.notes.length) && picked.length === groups.length) return onDone(mergeSummary(all));
    setDone(all);
    await qc.invalidateQueries({ queryKey: TRADE_KEY });
    setBusy("");
  };
  const keep = async (g: DuplicateGroup) => {
    setError("");
    setBusy("正在记下…");
    try {
      await keepDuplicates(g.orders.map((o) => o.id));
      await qc.invalidateQueries({ queryKey: TRADE_KEY });
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };
  const toggle = (key: string) => setOff((s) => { const n = new Set(s); if (!n.delete(key)) n.add(key); return n; });

  return (
    <Drawer
      title="重复的订单"
      sub={groups.length ? <span>同一个订单号记了几张单，件数和资金被重复算。合掉多出来的，在「最近删除」里留 30 天，能找回来。</span> : undefined}
      onClose={leave}
      busy={Boolean(busy)}
      foot={groups.length ? <>
        {error ? <p className="form-msg form-msg-error sell-error" role="alert">{error}</p> : null}
        {picked.length < groups.length ? <p className="trade-foot-sum"><small>{groups.length - picked.length} 组这次不合</small></p> : null}
        <button type="button" className="btn-primary" disabled={Boolean(busy) || !picked.length} onClick={() => void merge()}>{busy || (picked.length ? `合并这 ${picked.length} 组` : "没有选要合并的")}</button>
      </> : good.length ? <button type="button" className="btn-primary" onClick={leave}>完成</button> : undefined}
    >
      <div className="trade-form">
        {q.error ? <p className="form-msg form-msg-error" role="alert">{(q.error as Error).message}</p> : null}
        {q.isLoading ? <p className="field-hint">正在找重复的订单…</p> : null}
        {done.length ? (
          <div className="form-msg" role="status">
            {mergeSummary(done)}
            {noted.map((n) => <p key={n.orderNo + n.text}><bdi>{n.orderNo}</bdi>：{n.text}</p>)}
          </div>
        ) : null}
        {q.data && !groups.length && !done.length ? <p className="trade-empty">没有重复的订单。</p> : null}
        <ul className="dup-list" aria-label="重复的订单">
          {groups.map((g) => (
            <GroupCard
              key={g.key}
              group={g}
              on={!off.has(g.key)}
              choice={choiceOf(g)}
              error={failed.get(g.key)}
              busy={Boolean(busy)}
              onToggle={() => toggle(g.key)}
              onChoose={(c) => setChoices((all) => ({ ...all, [g.key]: c }))}
              onKeep={() => void keep(g)}
            />
          ))}
        </ul>
      </div>
    </Drawer>
  );
}

function GroupCard({ group: g, on, choice, error, busy, onToggle, onChoose, onKeep }: {
  group: DuplicateGroup;
  on: boolean;
  choice: MergeChoice;
  error: string | undefined;
  busy: boolean;
  onToggle: () => void;
  onChoose: (c: MergeChoice) => void;
  onKeep: () => void;
}) {
  const traded = g.orders.reduce((n, o) => n + o.traded, 0);
  const merges = mergesOf(g, choice);
  const kept = g.orders.filter((o) => !choice.into[o.id]).length;
  const name = g.orders.find((o) => o.name)?.name || "没有商品名";
  return (
    <li className="dup-card" data-off={(!on && merges.length > 0) || undefined}>
      <div className="dup-head">
        <label>
          <input type="checkbox" className="ledger-check" checked={on && merges.length > 0} disabled={busy || !merges.length} onChange={onToggle} aria-label={`合并 ${g.orderNo}`} />
          <span><strong>{name}</strong><small><bdi>{g.orderNo}</bdi> · {g.orders.length} 张单</small></span>
        </label>
        <button type="button" className="od-link" disabled={busy} title="记住，以后不再列出来" onClick={onKeep}>不是重复的</button>
      </div>
      <div className="dup-orders">
        {g.orders.map((o, i) => {
          // 这张所在的那一次合并；几张都留着时没有
          const mine = merges.find((m) => m.keepId === o.id || m.dropIds.includes(o.id));
          return (
            <section key={o.id} data-keep={!choice.into[o.id] || undefined} aria-label={`第 ${i + 1} 张单`}>
              <h3>第 {i + 1} 张<small>{o.createdDay} 录入</small></h3>
              <dl>
                {factsOf(g, o).map((f) => <div key={f.what} data-differs={f.differs || undefined}><dt>{f.what}</dt><dd>{f.text}</dd></div>)}
              </dl>
              <select aria-label={`第 ${i + 1} 张留着还是合掉`} value={choice.into[o.id] ?? ""} disabled={busy || (!on && merges.length > 0)} onChange={(e) => onChoose(chooseInto(choice, o.id, e.target.value || null))}>
                <option value="">留着</option>
                {g.orders.map((x, n) => (x.id === o.id ? null : <option key={x.id} value={x.id}>合进第 {n + 1} 张</option>))}
              </select>
              {mine ? <label><input type="radio" name={`items ${mine.keepId}`} checked={mine.itemsFrom === o.id} disabled={busy || !on} onChange={() => onChoose({ ...choice, itemsFrom: { ...choice.itemsFrom, [mine.keepId]: o.id } })} />商品和件数照这张</label> : null}
            </section>
          );
        })}
      </div>
      {kept > 1 ? <p className="od-muted">{merges.length ? `有 ${kept} 张像是分开买的，都留着。` : "这几张像是分开买的，先都留着。"}真录重了，就选「合进第几张」；没录重，点「不是重复的」，以后不再问。</p> : null}
      {traded ? <p className="od-muted">有 {traded} 件上过架或卖过，合并后记录都还在。</p> : null}
      {error ? <p className="form-msg form-msg-error" role="alert">{error}</p> : null}
    </li>
  );
}
