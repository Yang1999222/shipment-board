/**
 * v2.53.0 设置 · AI 模型（Stitch「设置 · AI 模型」）：模型提供方（Claude / DeepSeek /
 * OpenAI 兼容接口 / 本地 Ollama）、按功能选择模型（含备用模型）、隐私与脱敏、用量与预算。v3 P5 加「自动写小结」的开关。
 *
 * Key 只写不读：输入框永远是空的，保存后只显示尾号；留空保存 = 不改。
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AiStatusNotice } from "./AiStatusNotice.tsx";
import type { Notify } from "./Toast.tsx";
import {
  AI_SETTINGS_KEY,
  addAiProvider,
  clearAiProvider,
  cny,
  fetchAiSettings,
  fetchProviderModels,
  saveAiProvider,
  saveAiSettings,
  testAiProvider,
  type AiFeatureView,
  type AiSettingsView,
  type ProviderInput,
} from "../lib/aiApi.ts";
import {
  AI_PROVIDERS,
  AI_REGION_LABEL,
  AI_REGIONS,
  PRESET_PROVIDERS,
  groupModelOptions,
  isCustomProvider,
  isPresetProvider,
  modelLabel,
  type AiFeatureId,
  type AiPrivacy,
  type AiProviderId,
  type AiRegion,
  type CustomModel,
} from "../lib/aiCatalog.ts";
import { shanghaiMinute } from "../lib/shanghaiTime.ts";

const shortTime = (iso: string | null) => (iso ? shanghaiMinute(Date.parse(iso)).slice(5) : "");

type Draft = {
  routes: Record<AiFeatureId, { model: string | null; fallback: string | null }>;
  privacy: AiPrivacy;
  monthly: string;
  summary: AiSettingsView["summary"];
};

function draftOf(v: AiSettingsView): Draft {
  const routes = {} as Draft["routes"];
  for (const f of v.features) routes[f.id] = { model: f.model, fallback: f.fallback };
  return { routes, privacy: { ...v.privacy }, monthly: String(v.budget.monthlyCny), summary: { ...v.summary } };
}

export function AiModelSettings({ onOpenLogs, onNotify }: { onOpenLogs?: () => void; onNotify?: Notify }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: AI_SETTINGS_KEY, queryFn: fetchAiSettings, staleTime: 5_000 });
  // 没动过时跟着服务端走；一改就记成本地草稿
  const [localDraft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const view = q.data;
  const draft = localDraft ?? (view ? draftOf(view) : null);

  const dirty = useMemo(() => {
    if (!view || !draft) return false;
    return JSON.stringify(draftOf(view)) !== JSON.stringify(draft);
  }, [view, draft]);

  if (q.isError) return <p className="form-msg form-msg-error">读不到 AI 设置：{(q.error as Error).message}</p>;
  if (!view || !draft) return <p className="field-hint">加载中…</p>;

  function applied(next: AiSettingsView, keepDraft = true) {
    qc.setQueryData(AI_SETTINGS_KEY, next);
    // 服务商变了，可选模型和默认模型也跟着变：没改过的地方按新的来
    if (!keepDraft || !dirty) setDraft(null);
  }

  async function save() {
    if (!draft) return;
    const monthly = Number(draft.monthly);
    if (!Number.isFinite(monthly) || monthly < 0) {
      setMsg({ tone: "error", text: "月度上限要填 0 或以上的数字（0 = 不设上限）" });
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      const next = await saveAiSettings({ routes: draft.routes, privacy: draft.privacy, budget: { monthlyCny: monthly }, summary: draft.summary });
      applied(next, false);
      setMsg({ tone: "ok", text: "已保存" });
      onNotify?.("AI 模型设置已保存");
    } catch (err) {
      setMsg({ tone: "error", text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  }

  const budget = view.budget;
  const pct = budget.monthlyCny > 0 ? Math.min(100, Math.round(budget.ratio * 100)) : 0;

  return (
    <div className="ai-settings">
      <p className="ai-shield">
        <ShieldGlyph />
        AI 只能通过只读工具查询包裹与轨迹；改标签、改日期等操作需你确认。API Key 仅保存在本地后端。
      </p>

      {view.status === "unconfigured" ? <AiStatusNotice notice={{ kind: "unconfigured" }} /> : null}
      {view.status === "budget_exhausted" ? (
        <AiStatusNotice notice={{ kind: "budget_exhausted", spent: budget.costCny, limit: budget.monthlyCny, resumeLabel: budget.resumeLabel }} />
      ) : null}
      {view.status === "budget_warn" ? <AiStatusNotice notice={{ kind: "budget_warn", spent: budget.costCny, limit: budget.monthlyCny }} /> : null}

      <section className="ai-block" aria-labelledby="ai-providers-h">
        <header className="ai-block-head">
          <h4 id="ai-providers-h">模型提供方</h4>
          <p>配置云端推理接口或本地模型端点，支持按任务分别指定模型。</p>
        </header>
        <div className="ai-provider-list">
          {AI_PROVIDERS.filter((p) => p.id !== "openai" || view.providers.openai.configured).map((p) => (
            <ProviderCard key={p.id} id={p.id} view={view} onApplied={(next) => applied(next)} onNotify={onNotify} />
          ))}
          {view.providers.custom.map((c) => (
            <ProviderCard key={c.id} id={c.id} view={view} onApplied={(next) => applied(next)} onNotify={onNotify} />
          ))}
          <AddProvider view={view} onApplied={(next) => applied(next)} onNotify={onNotify} />
        </div>
        <p className="field-hint">「数据发往」说明运单内容会发到哪里：境内、境外，或者只在这台电脑上（本地模型）。按功能选模型时只列已经配好的服务商。</p>
      </section>

      <section className="ai-block" aria-labelledby="ai-routes-h">
        <header className="ai-block-head">
          <h4 id="ai-routes-h">按功能选择模型</h4>
          <p>为不同业务场景分配默认模型，含敏感地址的录入默认走本地模型。</p>
        </header>
        <table className="ai-route-table">
          <thead>
            <tr>
              <th scope="col">功能</th>
              <th scope="col">选用模型</th>
              <th scope="col">备用模型</th>
            </tr>
          </thead>
          <tbody>
            {view.features.map((f) => (
              <RouteRow
                key={f.id}
                f={f}
                value={draft.routes[f.id]}
                onChange={(v) => setDraft({ ...draft, routes: { ...draft.routes, [f.id]: v } })}
              />
            ))}
          </tbody>
        </table>
        <p className="field-hint">每项可单独更换模型；不支持工具调用的模型会置灰并说明原因。可为每项设置备用模型：主模型限流、超时或拒答时自动接管。</p>
      </section>

      <section className="ai-block" aria-labelledby="ai-summary-h">
        <header className="ai-block-head">
          <h4 id="ai-summary-h">自动写小结</h4>
          <p>数字由看板算好，AI 只写成话。没接 AI、预算用完或 AI 写错数字时，由规则生成。用哪个模型在上面选。</p>
        </header>
        <div className="ai-privacy">
          {([["daily", "每天早上 8 点写今天的小结"], ["weekly", "每周一早上 8 点写上一周的小结"]] as const).map(([k, label]) => (
            <label key={k} className="ai-check">
              <input type="checkbox" checked={draft.summary[k]} onChange={(e) => setDraft({ ...draft, summary: { ...draft.summary, [k]: e.target.checked } })} />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <p className="field-hint">到点时电脑没开，下次打开会补最近的一份。</p>
      </section>

      <section className="ai-block" aria-labelledby="ai-privacy-h">
        <header className="ai-block-head">
          <h4 id="ai-privacy-h">隐私与脱敏</h4>
          <p>控制发送至外部模型接口前自动脱敏的字段范围。本地模型同样按这里处理。</p>
        </header>
        <div className="ai-privacy">
          {(
            [
              ["hideRecipient", "隐藏收件人姓名与电话"],
              ["cityOnly", "隐藏详细地址只保留城市"],
              ["allowProductName", "允许发送商品名"],
              ["allowAmount", "允许发送订单金额"],
            ] as [keyof AiPrivacy, string][]
          ).map(([k, label]) => (
            <label key={k} className="ai-check">
              <input
                type="checkbox"
                checked={draft.privacy[k]}
                onChange={(e) => setDraft({ ...draft, privacy: { ...draft.privacy, [k]: e.target.checked } })}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </section>

      <section className="ai-block" aria-labelledby="ai-budget-h">
        <header className="ai-block-head">
          <h4 id="ai-budget-h">用量与预算</h4>
        </header>
        <div className="ai-budget">
          <div className="ai-meter" data-state={budget.state} role="meter" aria-label="本月 AI 费用占上限" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <span className="ai-meter-num tabular-nums">{budget.monthlyCny > 0 ? `${pct}%` : "—"}</span>
            <span className="ai-meter-bar" aria-hidden="true">
              <span style={{ width: `${pct}%` }} />
            </span>
          </div>
          <dl className="ai-budget-stats">
            <div>
              <dt>本月调用</dt>
              <dd className="tabular-nums">{budget.calls.toLocaleString("en-US")} 次</dd>
            </div>
            <div>
              <dt>估算费用</dt>
              <dd className="tabular-nums">{cny(budget.costCny)}</dd>
            </div>
            <div>
              <dt>
                <label htmlFor="ai-budget-monthly">月度上限</label>
              </dt>
              <dd>
                <span className="ai-money-input">
                  CNY
                  <input
                    id="ai-budget-monthly"
                    inputMode="decimal"
                    value={draft.monthly}
                    onChange={(e) => setDraft({ ...draft, monthly: e.target.value })}
                  />
                </span>
              </dd>
            </div>
          </dl>
        </div>
        {budget.byProvider.length ? (
          <table className="ai-usage-table">
            <caption>本月按服务商</caption>
            <thead>
              <tr>
                <th scope="col">服务商</th>
                <th scope="col">调用</th>
                <th scope="col">估算费用</th>
              </tr>
            </thead>
            <tbody>
              {budget.byProvider.map((r) => (
                <tr key={r.provider}>
                  <th scope="row">{r.name}</th>
                  <td className="tabular-nums">{r.calls.toLocaleString("en-US")} 次</td>
                  <td className="tabular-nums">{r.free ? "免费" : cny(r.costCny)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        <p className="field-hint">超限后自动暂停 AI 并提示（用到 80% 先提醒）；本地模型不计费、不受影响。填 0 = 不设上限。Claude 按官方美元标价和当天汇率估算。</p>
      </section>

      <div className="ai-settings-foot">
        {onOpenLogs ? (
          <button type="button" className="ai-link" onClick={onOpenLogs}>
            <HistoryGlyph /> AI 操作日志
          </button>
        ) : (
          <span />
        )}
        <div className="ai-settings-save">
          {msg ? (
            <span className={msg.tone === "ok" ? "form-msg form-msg-ok" : "form-msg form-msg-error"} role={msg.tone === "ok" ? "status" : "alert"}>
              {msg.text}
            </span>
          ) : null}
          <button type="button" className="btn-primary" disabled={saving || !dirty} aria-busy={saving || undefined} onClick={() => void save()}>
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}

function RouteRow({
  f,
  value,
  onChange,
}: {
  f: AiFeatureView;
  value: { model: string | null; fallback: string | null };
  onChange: (v: { model: string | null; fallback: string | null }) => void;
}) {
  const id = useId();
  const cloudSensitive = f.sensitive && value.model && !value.model.startsWith("ollama:");
  const current = f.options.find((o) => o.ref === value.model);
  // v2.59.0 按服务商分组，只列配好的（当前选着的照样列出来）
  const groups = groupModelOptions(f.options, [value.model, value.fallback]);
  return (
    <tr>
      <th scope="row">
        <label htmlFor={`${id}-m`}>{f.label}</label>
        {f.needsTools ? <span className="ai-tag">需工具调用</span> : null}
        {f.sensitive ? <span className="ai-tag" data-tone="warn">含地址</span> : null}
      </th>
      <td>
        <select id={`${id}-m`} value={value.model ?? ""} onChange={(e) => onChange({ ...value, model: e.target.value || null })}>
          <option value="">— 不用 AI —</option>
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.options.map((o) => (
                <option key={o.ref} value={o.ref} disabled={Boolean(o.disabledReason)}>
                  {o.label}
                  {o.disabledReason ? `（${o.disabledReason}）` : ""}
                </option>
              ))}
            </optgroup>
          ))}
          {value.model && !current ? <option value={value.model}>{modelLabel(value.model)}（已不在列表里）</option> : null}
        </select>
        {cloudSensitive ? <p className="ai-row-warn">这项会把收件地址发给云端模型（按隐私设置脱敏后）。</p> : null}
      </td>
      <td>
        <select aria-label={`${f.label} 备用模型`} value={value.fallback ?? ""} onChange={(e) => onChange({ ...value, fallback: e.target.value || null })}>
          <option value="">不设备用</option>
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.options
                .filter((o) => o.ref !== value.model)
                .map((o) => (
                  <option key={o.ref} value={o.ref} disabled={Boolean(o.disabledReason)}>
                    {o.label}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
      </td>
    </tr>
  );
}

type ProviderRow = {
  configured: boolean;
  keyTail?: string | null;
  baseUrl?: string | null;
  models?: CustomModel[];
  verifiedAt: string | null;
  lastError: string | null;
  source?: "settings" | "env" | null;
  unreadable?: boolean;
};

type CardMeta = { name: string; hint: string; region: AiRegion; custom: boolean };

function cardMeta(id: AiProviderId, view: AiSettingsView): CardMeta {
  if (isCustomProvider(id)) {
    const c = view.providers.custom.find((x) => x.id === id);
    return { name: c?.name ?? id, hint: "自己加的 OpenAI 兼容接口。", region: c?.region ?? "unknown", custom: true };
  }
  const m = AI_PROVIDERS.find((p) => p.id === id)!;
  return { name: m.name, hint: m.hint, region: m.region, custom: false };
}

function rowOf(id: AiProviderId, view: AiSettingsView): ProviderRow {
  if (isCustomProvider(id)) return view.providers.custom.find((x) => x.id === id) ?? { configured: false, verifiedAt: null, lastError: null };
  return view.providers[id] as ProviderRow;
}

function RegionTag({ region }: { region: AiRegion }) {
  return (
    <span className="ai-tag ai-region" data-region={region} title="运单内容会发到哪里">
      数据发往 {AI_REGION_LABEL[region]}
    </span>
  );
}

function ProviderCard({ id, view, onApplied, onNotify }: { id: AiProviderId; view: AiSettingsView; onApplied: (v: AiSettingsView) => void; onNotify?: Notify }) {
  const meta = cardMeta(id, view);
  const row = rowOf(id, view);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<"" | "test" | "save" | "clear">("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  /** 没存上的原因写在表单的按钮上面：拉来的模型一多，卡片顶上就在屏幕外了 */
  const [formError, setFormError] = useState("");

  const state = !row.configured
    ? { tone: "off", label: "未配置" }
    : row.lastError
      ? { tone: "error", label: "连接失败" }
      : row.verifiedAt
        ? { tone: "ok", label: "已连接" }
        : { tone: "idle", label: "已配置 · 未测试" };

  async function test() {
    setBusy("test");
    setResult(null);
    try {
      const next = await testAiProvider(id);
      onApplied(next);
      if (next.test) setResult({ ok: next.test.ok, text: next.test.message });
    } catch (err) {
      setResult({ ok: false, text: (err as Error).message });
    } finally {
      setBusy("");
    }
  }

  const noModels = row.configured && id !== "anthropic" && !row.models?.length;

  return (
    <article className="ai-provider" data-state={state.tone} aria-label={meta.name}>
      <div className="ai-provider-row">
        <div className="ai-provider-copy">
          <h5>
            {id === "ollama" ? (
              <>
                本地模型（Ollama · <code>{row.baseUrl}</code>）
              </>
            ) : (
              meta.name
            )}
            <span className="ai-state" data-tone={state.tone}>
              {state.label}
            </span>
            <RegionTag region={meta.region} />
          </h5>
          <p className="ai-provider-meta tabular-nums">
            {row.configured ? (
              <>
                {row.keyTail ? (
                  <>
                    Key 尾号 <code>{row.keyTail}</code>
                    {row.source === "env" ? "（来自 .env）" : ""}
                  </>
                ) : null}
                {id !== "anthropic" && id !== "ollama" ? <span className="ai-sep">{row.baseUrl}</span> : null}
                {row.models?.length ? <span className="ai-sep">{row.models.map((m) => m.name).join("、")}</span> : null}
                {noModels ? <span className="ai-sep ai-error-text">还没有模型：点「编辑」拉取模型列表或手动填写</span> : null}
                {row.lastError ? (
                  <span className="ai-sep ai-error-text">{row.lastError}</span>
                ) : row.verifiedAt ? (
                  <span className="ai-sep">测试连接通过 {shortTime(row.verifiedAt)}</span>
                ) : null}
              </>
            ) : row.unreadable ? (
              "保存的 Key 解不开（加密钥匙换过），请重新填写。"
            ) : (
              meta.hint
            )}
          </p>
        </div>
        <div className="ai-provider-actions">
          <button type="button" className="btn-ghost btn-sm" disabled={!row.configured || noModels || Boolean(busy)} aria-busy={busy === "test" || undefined} onClick={() => void test()}>
            {busy === "test" ? "测试中…" : "测试连接"}
          </button>
          <button type="button" className="btn-ghost btn-sm" aria-expanded={editing} onClick={() => { setEditing(!editing); setFormError(""); }}>
            {row.configured || meta.custom ? "编辑" : "添加"}
          </button>
        </div>
      </div>
      {result ? (
        <p className={result.ok ? "form-msg form-msg-ok" : "form-msg form-msg-error"} role={result.ok ? "status" : "alert"}>
          {result.text}
        </p>
      ) : null}
      {editing ? (
        <ProviderForm
          id={id}
          row={row}
          meta={meta}
          busy={busy}
          error={formError}
          onCancel={() => { setEditing(false); setFormError(""); }}
          onSave={async (input) => {
            setBusy("save");
            setResult(null);
            setFormError("");
            try {
              onApplied(await saveAiProvider(id, input));
              setEditing(false);
              setResult({ ok: true, text: "已保存，可以点「测试连接」试一下。" });
              // 表单收起后页面变短，卡片可能不在眼前
              onNotify?.(`「${meta.name}」已保存`);
            } catch (err) {
              setFormError((err as Error).message);
            } finally {
              setBusy("");
            }
          }}
          onClear={async () => {
            if (meta.custom && !window.confirm(`删除提供方「${meta.name}」？\n用到它的功能会改回默认模型。`)) return;
            if (!meta.custom && !window.confirm(id === "ollama" ? "清除 Ollama 的设置？\n\n清除后用到它的功能会停，直到重新填写。" : `清除 ${meta.name} 的 Key？\n\n清除后用到它的功能会停，直到重新填写。Key 在这里看不到原文，请确认别处还留着。`)) return;
            setBusy("clear");
            setFormError("");
            try {
              onApplied(await clearAiProvider(id));
              setEditing(false);
              // 删掉的提供方整张卡片都没了，只能写在底部提示条
              if (meta.custom) onNotify?.(`已删除提供方「${meta.name}」`);
              else setResult({ ok: true, text: id === "ollama" ? "设置已清除。" : "Key 已清除。" });
            } catch (err) {
              setFormError((err as Error).message);
            } finally {
              setBusy("");
            }
          }}
        />
      ) : null}
    </article>
  );
}

/** v2.59.0「＋ 添加提供方」：任何 OpenAI 兼容接口 */
function AddProvider({ view, onApplied, onNotify }: { view: AiSettingsView; onApplied: (v: AiSettingsView) => void; onNotify?: Notify }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"" | "save">("");
  const [error, setError] = useState<string | null>(null);
  const full = view.providers.custom.length >= view.customMax;
  if (!open) {
    return (
      <button type="button" className="ai-provider-add" disabled={full} onClick={() => setOpen(true)}>
        ＋ 添加提供方
        <span>{full ? `最多 ${view.customMax} 个，删掉不用的再加` : "任何 OpenAI 兼容接口（自己部署的、其它云厂商的）"}</span>
      </button>
    );
  }
  return (
    <article className="ai-provider" data-state="off" aria-label="添加提供方">
      <h5>添加提供方</h5>
      <ProviderForm
        id="new"
        row={{ configured: false, verifiedAt: null, lastError: null }}
        meta={{ name: "", hint: "", region: "unknown", custom: true }}
        busy={busy}
        error={error ?? ""}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
        onSave={async (input) => {
          if (!input.name?.trim()) return setError("请填写名称");
          if (!input.baseUrl) return setError("请填写 Base URL");
          setBusy("save");
          setError(null);
          try {
            const next = await addAiProvider({ ...input, name: input.name, baseUrl: input.baseUrl });
            onApplied(next);
            setOpen(false);
            onNotify?.(`已添加提供方「${input.name.trim()}」`);
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy("");
          }
        }}
        onClear={async () => {}}
      />
    </article>
  );
}

function ProviderForm({
  id,
  row,
  meta,
  busy,
  error,
  onSave,
  onCancel,
  onClear,
}: {
  id: AiProviderId | "new";
  row: ProviderRow;
  meta: CardMeta;
  busy: string;
  error: string;
  onSave: (input: ProviderInput) => Promise<void> | void;
  onCancel: () => void;
  onClear: () => Promise<void>;
}) {
  const fid = useId();
  const isNew = id === "new";
  const hasKey = id !== "ollama";
  const hasUrl = id !== "anthropic";
  const hasModels = id !== "anthropic";
  const priced = id !== "anthropic" && id !== "ollama";
  const [key, setKey] = useState("");
  const [url, setUrl] = useState(row.baseUrl ?? "");
  const [name, setName] = useState(meta.name);
  const [region, setRegion] = useState<AiRegion>(meta.region);
  const blank = (): CustomModel => ({ name: "", tools: id !== "ollama", inCny: 0, outCny: 0 });
  const [models, setModels] = useState<CustomModel[]>(row.models?.length ? row.models : [blank()]);
  const [list, setList] = useState<{ busy: boolean; names: string[] | null; error: string | null; filter: string }>({ busy: false, names: null, error: null, filter: "" });

  function submit() {
    const input: ProviderInput = {};
    if (hasKey && key.trim()) input.key = key.trim();
    if (hasUrl) input.baseUrl = url.trim() || null;
    if (hasModels) input.models = models.filter((m) => m.name.trim()).map((m) => ({ ...m, name: m.name.trim() }));
    if (meta.custom) {
      input.name = name.trim();
      input.region = region;
    }
    void onSave(input);
  }

  // Only the newest pull may fill the list: typing fires several in a row.
  const pullSeq = useRef(0);
  async function pull(auto = false) {
    const seq = ++pullSeq.current;
    setList((cur) => ({ ...cur, busy: true, error: null }));
    try {
      const names = await fetchProviderModels(id, { baseUrl: url.trim() || null, key: key.trim() || null });
      if (seq !== pullSeq.current) return;
      setList((cur) => ({ busy: false, names, error: null, filter: auto ? cur.filter : "" }));
    } catch (err) {
      if (seq !== pullSeq.current) return;
      setList((cur) => ({ ...cur, busy: false, names: auto ? cur.names : null, error: (err as Error).message }));
    }
  }

  // v2.64.0 自动拉取：Key（刚填的或已保存的）和地址都有时，停手 0.8 秒后自己去问服务商有哪些模型；
  // 打开已配置好的服务商也拉一次。手动按钮保留，用来重试。
  const canAutoPull =
    hasModels &&
    (!hasKey || key.trim().length >= 8 || Boolean(row.keyTail)) &&
    (!hasUrl || /^https?:\/\/\S+/i.test(url.trim()) || (!isNew && isPresetProvider(id) && !url.trim()));
  useEffect(() => {
    if (!canAutoPull) return;
    const t = window.setTimeout(() => void pull(true), 800);
    return () => window.clearTimeout(t);
    // pull reads key / url from this render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canAutoPull, key, url]);

  const has = (n: string) => models.some((m) => m.name.trim() === n);
  const addPulled = (n: string) => {
    if (has(n)) return;
    const rest = models.filter((m) => m.name.trim());
    setModels([...rest, { ...blank(), name: n }]);
  };

  const setModel = (i: number, patch: Partial<CustomModel>) => setModels(models.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  const shown = (list.names ?? []).filter((n) => !list.filter.trim() || n.toLowerCase().includes(list.filter.trim().toLowerCase()));

  return (
    <form
      className="ai-provider-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {meta.custom ? (
        <div className="ai-field-pair">
          <label className="ai-field" htmlFor={`${fid}-name`}>
            <span>名称</span>
            <input id={`${fid}-name`} maxLength={40} placeholder="如 公司内网模型" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="ai-field" htmlFor={`${fid}-region`}>
            <span>数据发往</span>
            <select id={`${fid}-region`} value={region} onChange={(e) => setRegion(e.target.value as AiRegion)}>
              {AI_REGIONS.map((r) => (
                <option key={r} value={r}>
                  {AI_REGION_LABEL[r]}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      {hasKey ? (
        <label className="ai-field" htmlFor={`${fid}-key`}>
          <span>API Key</span>
          <input
            id={`${fid}-key`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={row.keyTail ? `已保存 ${row.keyTail}，留空不改` : "粘贴 API Key"}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </label>
      ) : null}
      {hasUrl ? (
        <label className="ai-field" htmlFor={`${fid}-url`}>
          <span>{id === "ollama" ? "Ollama 地址" : "Base URL"}</span>
          <input
            id={`${fid}-url`}
            spellCheck={false}
            placeholder={id === "ollama" ? "http://localhost:11434" : !isNew && isPresetProvider(id) ? PRESET_PROVIDERS[id].baseUrl : "https://api.example.com/v1"}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
      ) : null}
      {hasModels ? (
        <fieldset className="ai-models">
          <legend>模型</legend>
          <div className="ai-pull">
            <button type="button" className="btn-ghost btn-sm" disabled={list.busy} aria-busy={list.busy || undefined} onClick={() => void pull()}>
              {list.busy ? "拉取中…" : list.names ? "重新拉取" : "拉取模型列表"}
            </button>
            <span className="field-hint">填好 Key 和地址后会自动问服务商有哪些模型（没填就用已保存的）；点一下加到下面。</span>
          </div>
          {list.error ? (
            <p className="form-msg form-msg-error" role="alert">
              {list.error}
            </p>
          ) : null}
          {list.names ? (
            <div className="ai-pulled">
              <input aria-label="筛选模型" placeholder={`共 ${list.names.length} 个，输入筛选`} value={list.filter} onChange={(e) => setList({ ...list, filter: e.target.value })} />
              <ul role="list">
                {shown.slice(0, 60).map((n) => (
                  <li key={n}>
                    <button type="button" className="ai-pulled-item" aria-pressed={has(n)} disabled={has(n)} onClick={() => addPulled(n)}>
                      {has(n) ? "✓ " : "＋ "}
                      {n}
                    </button>
                  </li>
                ))}
              </ul>
              {shown.length > 60 ? <p className="field-hint">还有 {shown.length - 60} 个，输入筛选缩小范围。</p> : null}
            </div>
          ) : null}
          {models.map((m, i) => (
            <div key={i} className="ai-model-row">
              <input aria-label="模型名" placeholder={id === "ollama" ? "如 qwen3:8b" : "模型名"} spellCheck={false} value={m.name} onChange={(e) => setModel(i, { name: e.target.value })} />
              <label className="ai-check">
                <input type="checkbox" checked={m.tools} onChange={(e) => setModel(i, { tools: e.target.checked })} />
                <span>支持工具调用</span>
              </label>
              {priced ? (
                <>
                  <label className="ai-price">
                    输入
                    <input inputMode="decimal" aria-label={`${m.name || "模型"} 输入价格`} value={m.inCny || ""} placeholder="0" onChange={(e) => setModel(i, { inCny: Number(e.target.value) || 0 })} />
                  </label>
                  <label className="ai-price">
                    输出
                    <input inputMode="decimal" aria-label={`${m.name || "模型"} 输出价格`} value={m.outCny || ""} placeholder="0" onChange={(e) => setModel(i, { outCny: Number(e.target.value) || 0 })} />
                  </label>
                </>
              ) : null}
              <button type="button" className="btn-ghost btn-sm" aria-label={`删除模型 ${m.name}`} onClick={() => setModels(models.filter((_, j) => j !== i))}>
                删除
              </button>
            </div>
          ))}
          <button type="button" className="btn-ghost btn-sm" onClick={() => setModels([...models, blank()])}>
            ＋ 添加模型
          </button>
          {priced ? (
            <p className="field-hint">
              价格单位：人民币 / 百万 token，用来估算费用；不填按 0 计并在日志里标「未填价格」。拉取来的模型默认勾「支持工具调用」，不支持的请取消（对话助手要用工具）。
              {!isNew && isPresetProvider(id) ? (
                <>
                  {" "}
                  价格以{" "}
                  <a href={PRESET_PROVIDERS[id].pricingUrl} target="_blank" rel="noreferrer">
                    {PRESET_PROVIDERS[id].name} 官网价格页
                  </a>{" "}
                  为准。
                </>
              ) : null}
            </p>
          ) : null}
        </fieldset>
      ) : null}
      {error ? (
        <p className="form-msg form-msg-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="ai-form-actions">
        {meta.custom && !isNew ? (
          <button type="button" className="btn-ghost btn-sm danger" disabled={Boolean(busy)} onClick={() => void onClear()}>
            删除提供方
          </button>
        ) : row.configured ? (
          <button type="button" className="btn-ghost btn-sm danger" disabled={Boolean(busy)} onClick={() => void onClear()}>
            {id === "ollama" ? "清除设置" : "清除 Key"}
          </button>
        ) : (
          <span />
        )}
        <div>
          <button type="button" className="btn-ghost btn-sm" onClick={onCancel}>
            取消
          </button>
          <button type="submit" className="btn-primary btn-sm" disabled={Boolean(busy)} aria-busy={busy === "save" || undefined}>
            {busy === "save" ? "保存中…" : isNew ? "添加" : "保存"}
          </button>
        </div>
      </div>
    </form>
  );
}

const svg = { viewBox: "0 0 24 24", width: 16, height: 16, fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

function ShieldGlyph() {
  return (
    <svg {...svg}>
      <path d="M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6l8-3z" />
      <rect x="9" y="11" width="6" height="5" rx="1" />
      <path d="M10 11V9.5a2 2 0 0 1 4 0V11" />
    </svg>
  );
}

function HistoryGlyph() {
  return (
    <svg {...svg}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5M12 7v5l3 2" />
    </svg>
  );
}
