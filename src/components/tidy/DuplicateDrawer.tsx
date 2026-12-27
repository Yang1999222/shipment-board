/** 重复的订单：同一个订单号记了几张的，对着看，选好保留哪张、合掉哪张，一次合完。一个订单买了几样、分开录的，可以分开留着。 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { MailRefs } from "../../../shared/contracts/mailRef.ts";
import type { DuplicateGroup } from "../../../shared/contracts/duplicates.ts";
import { amountHint, defaultChoice, dropsOf, DUPLICATES_KEY, factsOf, fetchDuplicates, keepDuplicates, mergeOrders, mergeSummary, ROLE_LABEL, roleOf, separateWhy, setRole, type MergeChoice, type MergeOutcome, type OrderRole } from "../../lib/duplicatesApi.ts";
import { TRADE_KEY } from "../../lib/stockApi.ts";
import { leadMail, useMailRefs } from "../../lib/mailRefs.ts";
import { MailLinks } from "../MailLinks.tsx";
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
  const { orders: mailsOf } = useMailRefs({ orders: groups.flatMap((g) => g.orders.flatMap((o) => (o.source === "mail" ? [o.id] : []))) });
  const choiceOf = (g: DuplicateGroup) => choices[g.key] ?? defaultChoice(g);
  const picked = groups.filter((g) => !off.has(g.key));
  /** 全部分开留着的，不用合，只记一笔 */
  const apart = picked.filter((g) => !dropsOf(g, choiceOf(g)).length).length;
  const action = !picked.length ? "没有选中的" : !apart ? `合并这 ${picked.length} 组` : apart === picked.length ? "分开留着，以后不再问" : `合并 ${picked.length - apart} 组，分开留 ${apart} 组`;
  const good = done.filter((d) => d.ok);
  const noted = good.flatMap((d) => (d.ok && d.result ? d.result.notes.map((n) => ({ orderNo: d.orderNo, text: n })) : []));
  const failed = new Map(done.flatMap((d) => (d.ok ? [] : [[d.key, d.message] as const])));
  // 合过几组再关，外面也要刷新
  const leave = () => (good.length ? onDone(mergeSummary(good)) : onClose());

  const merge = async () => {
    setError("");
    setBusy(`正在合并 0 / ${picked.length}…`);
    const now = await mergeOrders(picked.map((group) => ({ group, choice: choiceOf(group) })), (n) => setBusy(`正在合并 ${n} / ${picked.length}…`));
    const all = [...good, ...now];
    if (now.every((x) => x.ok && !x.result?.notes.length) && picked.length === groups.length) return onDone(mergeSummary(all));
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
      sub={groups.length ? <span>同一个订单号记了几张单。合掉多出来的，在「最近删除」里留 30 天，能找回来。</span> : undefined}
      onClose={leave}
      busy={Boolean(busy)}
      foot={groups.length ? <>
        {error ? <p className="form-msg form-msg-error sell-error" role="alert">{error}</p> : null}
        {!busy && !error && done.length ? <p className={failed.size ? "form-msg form-msg-error sell-error" : "trade-foot-sum"} role={failed.size ? "alert" : "status"}>{mergeSummary(done)}{failed.size ? "，原因写在各组下面" : ""}</p> : null}
        {picked.length < groups.length ? <p className="trade-foot-sum"><small>{groups.length - picked.length} 组这次先不动</small></p> : null}
        <button type="button" className="btn-primary" disabled={Boolean(busy) || !picked.length} onClick={() => void merge()}>{busy || action}</button>
      </> : good.length ? <button type="button" className="btn-primary" onClick={leave}>完成</button> : undefined}
    >
      <div className="trade-form">
        {q.error ? <p className="form-msg form-msg-error" role="alert">{(q.error as Error).message}</p> : null}
        {q.isLoading ? <p className="field-hint">正在找重复的订单…</p> : null}
        {noted.length || (done.length && !groups.length) ? (
          <div className="form-msg" role="status">
            {groups.length ? null : mergeSummary(done)}
            {noted.map((n) => <p key={n.orderNo + n.text}><bdi>{n.orderNo}</bdi>：{n.text}</p>)}
          </div>
        ) : null}
        {q.data && !groups.length && !done.length ? <p className="trade-empty">没有重复的订单。</p> : null}
        <ul className="dup-list" aria-label="重复的订单">
          {groups.map((g) => (
            <GroupCard
              key={g.key}
              group={g}
              mailsOf={mailsOf}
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

function GroupCard({ group: g, mailsOf, on, choice, error, busy, onToggle, onChoose, onKeep }: {
  group: DuplicateGroup;
  mailsOf: MailRefs["orders"];
  on: boolean;
  choice: MergeChoice;
  error: string | undefined;
  busy: boolean;
  onToggle: () => void;
  onChoose: (c: MergeChoice) => void;
  onKeep: () => void;
}) {
  const traded = g.orders.reduce((n, o) => n + o.traded, 0);
  const merging = dropsOf(g, choice).length > 0;
  const moneyHint = merging ? amountHint(g, choice) : "";
  const name = g.orders.find((o) => o.id === choice.itemsFrom)?.name || g.orders.find((o) => o.name)?.name || "没有商品名";
  return (
    <li className="dup-card" data-off={!on || undefined}>
      <div className="dup-head">
        <label>
          <input type="checkbox" className="ledger-check" checked={on} disabled={busy} onChange={onToggle} aria-label={`处理 ${g.orderNo}`} />
          <span><strong>{name}</strong><small><bdi>{g.orderNo}</bdi> · {g.orders.length} 张单</small></span>
        </label>
        <button type="button" className="od-link" disabled={busy} title="记住，以后不再列出来" onClick={onKeep}>不是重复的</button>
      </div>
      <div className="dup-orders">
        {g.orders.map((o, i) => {
          const role = roleOf(choice, o.id);
          const why = role === "separate" ? separateWhy(g, o) : "";
          return (
            <section key={o.id} data-keep={role !== "drop" || undefined} aria-label={`第 ${i + 1} 张单`}>
              <h3>第 {i + 1} 张<small>{o.createdDay} 录入</small></h3>
              <dl>
                {factsOf(g, o).map((f) => <div key={f.what} data-differs={f.differs || undefined}><dt>{f.what}</dt><dd>{f.text}</dd></div>)}
              </dl>
              <MailLinks mail={leadMail(mailsOf[o.id])} />
              <select aria-label={`第 ${i + 1} 张怎么办`} value={role} disabled={busy || !on} onChange={(e) => onChoose(setRole(g, choice, o.id, e.target.value as OrderRole))}>
                {(Object.keys(ROLE_LABEL) as OrderRole[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
              {why ? <p className="od-muted">{why}</p> : null}
              {merging && role !== "separate" ? <label><input type="radio" name={`items ${g.key}`} checked={choice.itemsFrom === o.id} disabled={busy || !on} onChange={() => onChoose({ ...choice, itemsFrom: o.id })} />商品和件数照这张</label> : null}
            </section>
          );
        })}
      </div>
      {moneyHint ? <p className="od-muted">{moneyHint}</p> : null}
      {traded ? <p className="od-muted">有 {traded} 件上过架或卖过，合并后记录都还在。</p> : null}
      {error ? <p className="form-msg form-msg-error" role="alert">{error}</p> : null}
    </li>
  );
}
