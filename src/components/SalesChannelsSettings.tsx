/** v3.1 设置 · 销售渠道：新建、改名、手续费率、有没有商家编码、导入的列对应、顺序、停用。 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { IMPORT_FIELDS } from "../../shared/domain/salesImport.ts";
import { fetchStockSettings, saveStockSettings, TRADE_KEY } from "../lib/stockApi.ts";
import { createSalesChannel, NO_RATE_HINT, patchSalesChannel, SALES_CHANNELS_KEY, useSalesChannels, type ChannelResult, type SalesChannelView } from "../lib/salesChannelsApi.ts";

type Draft = { name: string; feeRate: string; hasSkuField: boolean };

function ChannelFields({ value, onChange, disabled }: { value: Draft; onChange: (d: Draft) => void; disabled?: boolean }) {
  return (
    <>
      <label className="sch-field">
        渠道名
        <input value={value.name} maxLength={20} disabled={disabled} placeholder="例如：小红书" onChange={(e) => onChange({ ...value, name: e.target.value })} />
      </label>
      <label className="sch-field">
        手续费率（%）
        <input value={value.feeRate} inputMode="decimal" maxLength={8} disabled={disabled} placeholder="没设" onChange={(e) => onChange({ ...value, feeRate: e.target.value })} />
      </label>
      <label className="sch-check">
        <input type="checkbox" checked={value.hasSkuField} disabled={disabled} onChange={(e) => onChange({ ...value, hasSkuField: e.target.checked })} />
        后台能填商家编码
      </label>
    </>
  );
}

const EMPTY: Draft = { name: "", feeRate: "", hasSkuField: true };

/** 发货满几天没退货就自动算交易成功（利润从预计变成已实现）。 */
function RealizeDays() {
  const q = useQuery({ queryKey: [...TRADE_KEY, "settings"], queryFn: fetchStockSettings });
  const qc = useQueryClient();
  const [text, setText] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; warn?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await saveStockSettings({ unsoldDays: q.data.unsoldDays, realizeDays: Number(text) });
      await qc.invalidateQueries({ queryKey: TRADE_KEY });
      setText(null);
      setMsg({ text: "已保存" });
    } catch (e) {
      setMsg({ text: (e as Error).message, warn: true });
    }
    setBusy(false);
  };
  return (
    <form className="sch-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="sch-field">
        发货几天后算交易成功
        <input value={text ?? String(q.data.realizeDays)} inputMode="numeric" maxLength={3} onChange={(e) => setText(e.target.value)} />
      </label>
      <button type="submit" className="btn-secondary btn-sm" disabled={busy || text == null || !/^\d+$/.test(text)}>{busy ? "保存中…" : "保存"}</button>
      <p className={msg ? (msg.warn ? "form-msg form-msg-warn" : "form-msg") : "field-hint"} role="status">{msg?.text ?? "到这天还没退货，就从预计利润转成已实现；也可以在卖出页手动点「交易成功」。"}</p>
    </form>
  );
}

export function SalesChannelsSettings() {
  const qc = useQueryClient();
  const q = useSalesChannels();
  const channels = q.data ?? [];
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; warn?: boolean } | null>(null);

  async function run(job: () => Promise<ChannelResult>, done: (c: SalesChannelView) => string): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setMsg(null);
    const r = await job();
    if (r.ok) await qc.invalidateQueries({ queryKey: SALES_CHANNELS_KEY });
    setMsg(r.ok ? { text: `${done(r.channel)}${r.channel.feeRate == null && !r.channel.disabled ? `。${NO_RATE_HINT}` : ""}` } : { text: r.message, warn: true });
    setBusy(false);
    return r.ok;
  }

  return (
    <div className="tagset">
      <p className="field-hint">
        卖出时选渠道，手续费按这里的费率自动填，也可以每笔单独改。费率空着和填 0 不一样：空着表示还没设，会一直提醒你。用不到的渠道停用就行，以前的卖出记录还在。
      </p>

      <RealizeDays />

      <form
        className="sch-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => createSalesChannel(draft), (c) => `已新建渠道「${c.name}」`).then((ok) => ok && setDraft(EMPTY));
        }}
      >
        <ChannelFields value={draft} onChange={setDraft} disabled={busy} />
        <button type="submit" className="btn-secondary btn-sm" disabled={busy || !draft.name.trim()}>
          添加渠道
        </button>
      </form>

      {msg ? (
        <p className={msg.warn ? "form-msg form-msg-warn" : "form-msg"} role="status">
          {msg.text}
        </p>
      ) : null}
      {q.isLoading ? <p className="field-hint">读取中…</p> : null}
      {q.isError ? <p className="form-msg form-msg-warn">读不到渠道：{(q.error as Error).message}</p> : null}

      {channels.length ? (
        <ul className="tagset-list" aria-label="渠道列表">
          {channels.map((c, i) => {
            const mapped = IMPORT_FIELDS.filter((f) => c.importMapping[f.key]);
            return (
              <li key={c.id} className="tagset-row" data-disabled={c.disabled || undefined}>
                <div className="tagset-main sch-main">
                  <strong>{c.name}</strong>
                  {c.disabled ? <span className="provider-badge">已停用</span> : null}
                  {c.feeRate == null ? <span className="sch-warn">{NO_RATE_HINT}</span> : <span className="tagset-count">手续费 {c.feeRate}%</span>}
                  <span className="tagset-count">{c.hasSkuField ? "有商家编码" : "没有商家编码，导入时手动选件"}</span>
                </div>
                <div className="tagset-actions">
                  <button type="button" className="tagset-icon" aria-label={`上移「${c.name}」`} title="上移" disabled={busy || i === 0} onClick={() => void run(() => patchSalesChannel(c.id, { position: i - 1 }), () => "顺序已保存")}>
                    ↑
                  </button>
                  <button type="button" className="tagset-icon" aria-label={`下移「${c.name}」`} title="下移" disabled={busy || i === channels.length - 1} onClick={() => void run(() => patchSalesChannel(c.id, { position: i + 1 }), () => "顺序已保存")}>
                    ↓
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    aria-expanded={editing === c.id}
                    onClick={() => {
                      setEditing(editing === c.id ? null : c.id);
                      setForm({ name: c.name, feeRate: c.feeRate ?? "", hasSkuField: c.hasSkuField });
                    }}
                  >
                    {editing === c.id ? "收起" : "编辑"}
                  </button>
                  <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void run(() => patchSalesChannel(c.id, { disabled: !c.disabled }), (x) => `「${x.name}」已${x.disabled ? "停用" : "启用"}`)}>
                    {c.disabled ? "启用" : "停用"}
                  </button>
                </div>
                {editing === c.id ? (
                  <form
                    className="sch-form sch-edit"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(() => patchSalesChannel(c.id, form), (x) => `「${x.name}」已保存`).then((ok) => ok && setEditing(null));
                    }}
                  >
                    <ChannelFields value={form} onChange={setForm} disabled={busy} />
                    <button type="submit" className="btn-secondary btn-sm" disabled={busy || !form.name.trim()}>
                      保存
                    </button>
                    <p className="field-hint sch-mapping">
                      {mapped.length ? `导入表格时的列对应：${mapped.map((f) => `${f.label} ← ${c.importMapping[f.key]}`).join("；")}` : "还没存列对应，第一次导入表格时会自动猜，猜错了可以改。"}
                      {Object.keys(c.importMapping).length ? (
                        <button type="button" className="od-link" disabled={busy} onClick={() => void run(() => patchSalesChannel(c.id, { importMapping: {} }), () => "列对应已清掉，下次导入重新认")}>
                          清掉
                        </button>
                      ) : null}
                    </p>
                  </form>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
