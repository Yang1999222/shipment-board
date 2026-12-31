import { useEffect, useMemo, useRef, useState } from "react";
import { BySide } from "../components/BySide.tsx";
import { goToBelow } from "../lib/goToBelow.ts";
import {
  clearProviderFields,
  fetchProviderCatalog,
  saveProviderFields,
  selectProvider,
  testProviderConnection,
  type ProviderCatalog,
  type ProviderInfo,
} from "../lib/providersApi.ts";

type Msg = { tone: "ok" | "error" | "info"; text: string } | null;

function errText(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}

const ROLE_BY_CATEGORY: Record<string, string> = {
  international: "轨迹数据来源",
  domestic: "国内聚合",
  carrier: "承运商直连",
  demo: "演示",
};

function roleTag(p: ProviderInfo): string {
  return ROLE_BY_CATEGORY[p.category] || "供应商";
}

function statusLine(p: ProviderInfo, isActive: boolean): string {
  if (isActive) return "正在使用 · 查件走这家";
  if (!p.fields.length) return "无需密钥 · 可直接选用";
  if (p.configured) return "已配置 · 可测试连接";
  return "未配置 · 先填密钥并保存";
}

/** 物流供应商: pick the provider every query uses, enter its keys, test them. */
export function ProvidersPage({ apiOnline }: { apiOnline: boolean }) {
  const [catalog, setCatalog] = useState<ProviderCatalog | null>(null);
  const [loadError, setLoadError] = useState("");
  const [pageMsg, setPageMsg] = useState<Msg>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // 手机上详情在列表下面：点了一家就滚过去
  const listRef = useRef<HTMLElement>(null);
  const detailRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetchProviderCatalog()
      .then((c) => {
        if (cancelled) return;
        setCatalog(c);
        setLoadError("");
        setSelectedId((prev) => prev || c.active || c.providers[0]?.id || null);
      })
      .catch((err) => !cancelled && setLoadError(errText(err)));
    return () => {
      cancelled = true;
    };
  }, [apiOnline]);

  const selected = useMemo(() => {
    if (!catalog) return null;
    return (
      catalog.providers.find((p) => p.id === selectedId) ||
      catalog.providers.find((p) => p.id === catalog.active) ||
      catalog.providers[0] ||
      null
    );
  }, [catalog, selectedId]);

  if (loadError) {
    return (
      <p className="form-msg form-msg-error" role="alert">
        读不到供应商设置：{loadError}
      </p>
    );
  }
  if (!catalog) return <p className="field-hint">加载中…</p>;

  const active = catalog.providers.find((p) => p.id === catalog.active);

  async function backToEnv() {
    try {
      setCatalog(await selectProvider(null));
      setPageMsg({ tone: "ok", text: "已改回按 .env 自动选择。" });
    } catch (err) {
      setPageMsg({ tone: "error", text: errText(err) });
    }
  }

  return (
    <section
      className="section providers-page providers-stitch"
      aria-labelledby="providers-heading"
    >
      <h2 id="providers-heading" className="visually-hidden">
        物流供应商
      </h2>

      {pageMsg ? (
        <p
          className={`form-msg form-msg-${pageMsg.tone === "error" ? "error" : "ok"}`}
          role="status"
        >
          {pageMsg.text}
        </p>
      ) : null}

      <div className="providers-stitch-split">
        <section
          ref={listRef}
          className="providers-list-panel"
          aria-label="供应商列表"
        >
          <header className="providers-list-head">
            <h3>已接入服务与承运商</h3>
            <span className="mono tabular-nums providers-list-count">
              {catalog.providers.length} 个服务
            </span>
          </header>

          <div className="providers-current-bar" aria-live="polite">
            <span className="providers-current-label">现在查件用</span>
            <strong>{active?.name || catalog.active}</strong>
            <span className="field-hint">
              {catalog.manual ? "你手动选择的" : "未手动选择，按 .env 自动决定"}
            </span>
            {catalog.manual ? (
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => void backToEnv()}
              >
                改回自动
              </button>
            ) : null}
          </div>

          <div className="providers-list" role="list">
            {catalog.providers.map((p) => {
              const isActive = catalog.active === p.id && catalog.manual;
              const isSelected = selected?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="listitem"
                  className="providers-list-item"
                  aria-current={isSelected ? "true" : undefined}
                  data-active={isActive ? "true" : undefined}
                  onClick={() => {
                    setSelectedId(p.id);
                    goToBelow(listRef.current, detailRef.current);
                  }}
                >
                  <div className="providers-list-item-top">
                    <span className="providers-list-item-name">{p.name}</span>
                    <span
                      className="providers-role-tag"
                      data-tone={
                        p.category === "international" ? "accent" : "muted"
                      }
                    >
                      {roleTag(p)}
                    </span>
                  </div>
                  <span className="providers-list-item-blurb">{p.blurb}</span>
                  <span className="providers-list-item-status mono">
                    {statusLine(p, isActive)}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section ref={detailRef} className="providers-detail-panel" aria-label="供应商详情">
          {selected ? (
            <ProviderDetail
              key={selected.id}
              provider={selected}
              catalog={catalog}
              isActive={catalog.active === selected.id && catalog.manual}
              onCatalog={(next) => {
                setCatalog(next);
              }}
            />
          ) : (
            <p className="empty">
              <BySide side="选择左侧供应商查看详情。" stacked="点上面一家供应商查看详情。" />
            </p>
          )}
        </section>
      </div>
    </section>
  );
}

function initialDraft(p: ProviderInfo): Record<string, string> {
  const d: Record<string, string> = {};
  for (const f of p.fields) {
    d[f.key] = f.secret
      ? ""
      : f.value || (f.type === "select" ? f.options?.[0]?.value || "" : "");
  }
  return d;
}

function ProviderDetail({
  provider: p,
  catalog,
  isActive,
  onCatalog,
}: {
  provider: ProviderInfo;
  catalog: ProviderCatalog;
  isActive: boolean;
  onCatalog: (c: ProviderCatalog) => void;
}) {
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    initialDraft(p),
  );
  const [trackingNo, setTrackingNo] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "test" | "select" | "clear">(
    "",
  );
  const [msg, setMsg] = useState<Msg>(null);
  const [events, setEvents] = useState<
    { time: string; description: string }[]
  >([]);

  const savedOnPage = p.fields.some((f) => f.source === "settings");
  const hasFields = p.fields.length > 0;
  const catName =
    catalog.categories.find((c) => c.id === p.category)?.name || roleTag(p);

  /** What to send: typed secrets, changed plain fields; emptied page values are cleared. */
  function changes() {
    const values: Record<string, string> = {};
    const clear: string[] = [];
    for (const f of p.fields) {
      const typed = (draft[f.key] || "").trim();
      if (f.secret) {
        if (typed) values[f.key] = typed;
      } else if (!typed && f.source === "settings") {
        clear.push(f.key);
      } else if (typed && typed !== (f.value || "")) {
        values[f.key] = typed;
      }
    }
    return { values, clear };
  }

  async function run(kind: typeof busy, job: () => Promise<void>) {
    setBusy(kind);
    setMsg(null);
    try {
      await job();
    } catch (err) {
      setMsg({ tone: "error", text: errText(err) });
    } finally {
      setBusy("");
    }
  }

  const save = () =>
    run("save", async () => {
      const { values, clear } = changes();
      if (!Object.keys(values).length && !clear.length) {
        setMsg({ tone: "info", text: "没有要保存的改动。" });
        return;
      }
      const next = await saveProviderFields(p.id, values, clear);
      onCatalog(next);
      const fresh = next.providers.find((x) => x.id === p.id);
      if (fresh) setDraft(initialDraft(fresh));
      setMsg({ tone: "ok", text: "已保存。建议点「测试连接」确认一下。" });
    });

  const test = () =>
    run("test", async () => {
      setEvents([]);
      const r = await testProviderConnection(
        p.id,
        changes().values,
        trackingNo.trim(),
      );
      setMsg({
        tone: r.ok ? "ok" : "error",
        text: `${r.message}${r.ms != null ? `（${r.ms} ms）` : ""}`,
      });
      setEvents(r.events || []);
    });

  const select = () =>
    run("select", async () => {
      onCatalog(await selectProvider(p.id));
      setMsg({ tone: "ok", text: `之后查件都用「${p.name}」。` });
    });

  const clearAll = () => {
    if (!window.confirm(`清除「${p.name}」在本页保存的内容？\n\n密钥在这里看不到原文，清除后要重新填写。.env 里的不受影响。`)) return;
    return run("clear", async () => {
      const next = await clearProviderFields(p.id);
      onCatalog(next);
      const fresh = next.providers.find((x) => x.id === p.id);
      if (fresh) setDraft(initialDraft(fresh));
      setMsg({
        tone: "ok",
        text: "已清除在本页保存的内容（.env 里的不受影响）。",
      });
    });
  };

  return (
    <div className="providers-detail">
      <header className="providers-detail-head">
        <div className="providers-detail-titles">
          <div className="providers-detail-title-row">
            <h3>{p.name}</h3>
            <span
              className="providers-role-tag"
              data-tone={p.category === "international" ? "accent" : "muted"}
            >
              {roleTag(p)}
            </span>
            {isActive ? (
              <span className="provider-badge" data-tone="active">
                正在使用
              </span>
            ) : null}
          </div>
          <p className="field-hint">
            角色说明：{p.blurb}
            {catName ? `（${catName}）` : ""}
          </p>
        </div>
        {p.website ? (
          <a
            className="btn-secondary btn-sm"
            href={p.website}
            target="_blank"
            rel="noopener noreferrer"
          >
            打开供应商入口
          </a>
        ) : null}
      </header>

      <div className="providers-metrics">
        <div className="providers-metric">
          <span className="providers-metric-label">运行状态</span>
          <strong
            className="providers-metric-value"
            data-tone={p.configured || !hasFields ? "ok" : undefined}
          >
            {!hasFields
              ? "可用"
              : p.configured
                ? isActive
                  ? "运行正常"
                  : "已配置"
                : "待配置"}
          </strong>
        </div>
        <div className="providers-metric">
          <span className="providers-metric-label">查件选用</span>
          <strong className="providers-metric-value">
            {isActive ? "当前活跃" : catalog.manual ? "未选用" : "跟随自动"}
          </strong>
        </div>
        <div className="providers-metric">
          <span className="providers-metric-label">密钥来源</span>
          <strong className="providers-metric-value">
            {p.fields.some((f) => f.source === "settings")
              ? "本页已保存"
              : p.fields.some((f) => f.source === "env")
                ? ".env"
                : hasFields
                  ? "未填写"
                  : "无需密钥"}
          </strong>
        </div>
      </div>

      <ol className="providers-workflow" aria-label="示例运单协作分工">
        <li>
          <span>美西入仓</span>
          <strong>转运仓称重入库后交给国际段承运商</strong>
        </li>
        <li>
          <span>国际清关</span>
          <strong>{p.name} 覆盖清关与干线节点回传</strong>
        </li>
        <li>
          <span>国内派送</span>
          <strong>末公里承运商接国内段单号后继续更新</strong>
        </li>
      </ol>

      <p className="field-hint">{p.pricing}</p>
      {p.keyHelp ? (
        <p className="field-hint">怎么拿密钥：{p.keyHelp}</p>
      ) : null}
      {p.docs ? (
        <p className="provider-links">
          <a href={p.docs} target="_blank" rel="noopener noreferrer">
            接口文档
          </a>
        </p>
      ) : null}

      {hasFields ? (
        <details className="providers-keys-fold">
          <summary>管理密钥与测试</summary>
        <form
          className="provider-fields"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          autoComplete="off"
        >
          {p.fields.map((f) => {
            const id = `pf-${p.id}-${f.key}`;
            return (
              <label key={f.key} className="field" htmlFor={id}>
                <span>
                  {f.label}
                  {f.configured ? (
                    <em className="provider-source">
                      {f.source === "env"
                        ? `来自 .env（${f.env}）`
                        : "已保存"}
                    </em>
                  ) : null}
                </span>
                {f.type === "select" ? (
                  <select
                    id={id}
                    value={draft[f.key] || ""}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, [f.key]: e.target.value }))
                    }
                  >
                    {f.options?.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={id}
                    type={f.secret ? "password" : "text"}
                    value={draft[f.key] || ""}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, [f.key]: e.target.value }))
                    }
                    placeholder={
                      f.secret && f.configured
                        ? "已保存（不显示），要换就重新输入"
                        : f.placeholder || ""
                    }
                    autoComplete={f.secret ? "new-password" : "off"}
                    spellCheck={false}
                    maxLength={512}
                  />
                )}
                {f.help ? <span className="field-hint">{f.help}</span> : null}
              </label>
            );
          })}
          <label className="field" htmlFor={`pf-${p.id}-trackno`}>
            <span>测试用运单号（可选）</span>
            <input
              id={`pf-${p.id}-trackno`}
              value={trackingNo}
              onChange={(e) => setTrackingNo(e.target.value)}
              placeholder="留空只验证密钥，不消耗查询次数"
              spellCheck={false}
              maxLength={64}
            />
          </label>
          <div className="provider-actions">
            <button
              type="submit"
              className="btn-primary btn-sm"
              disabled={Boolean(busy)}
            >
              {busy === "save" ? "保存中…" : "保存"}
            </button>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={Boolean(busy)}
              onClick={() => void test()}
            >
              {busy === "test" ? "测试中…" : "测试连接"}
            </button>
            {!isActive ? (
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={Boolean(busy) || !p.configured}
                title={p.configured ? undefined : "先填好必填项并保存"}
                onClick={() => void select()}
              >
                {busy === "select" ? "切换中…" : "用这家查件"}
              </button>
            ) : null}
            {savedOnPage ? (
              <button
                type="button"
                className="btn-ghost btn-sm provider-clear"
                disabled={Boolean(busy)}
                onClick={() => void clearAll()}
              >
                清除
              </button>
            ) : null}
          </div>
        </form>
        </details>
      ) : (
        <div className="provider-actions">
          {!isActive ? (
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={Boolean(busy)}
              onClick={() => void select()}
            >
              {busy === "select" ? "切换中…" : "用这家查件"}
            </button>
          ) : null}
        </div>
      )}

      {msg ? (
        <p
          className={`form-msg ${msg.tone === "error" ? "form-msg-error" : msg.tone === "ok" ? "form-msg-ok" : ""}`}
          role={msg.tone === "error" ? "alert" : "status"}
        >
          {msg.text}
        </p>
      ) : null}
      {events.length ? (
        <ol className="provider-events" aria-label="测试查到的轨迹">
          {events.map((e, i) => (
            <li key={`${e.time}-${i}`}>
              <time>{e.time}</time> {e.description}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
