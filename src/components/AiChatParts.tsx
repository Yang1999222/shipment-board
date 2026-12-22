/**
 * v2.66.0 AI 对话的显示部分（对话抽屉和「AI 助手」页共用）：回答排版、「已查询」折叠条、
 * 运单表格卡、按阶段条形图、确认卡、「@ 引用运单」弹层、整段消息列表。
 * 从 AiChatDrawer 搬出来，样式类名不变。
 */
import { useId, useState, type ReactNode } from "react";
import { modelLabel } from "../lib/aiCatalog.ts";
import {
  parseBlocks,
  pickShipments,
  toolSummary,
  traceLine,
  type ActionState,
  type Breakdown,
  type ChatAction,
  type ChatRef,
  splitCites,
  type Inline,
  type ToolTrace,
} from "../lib/aiChat.ts";
import { mdTime } from "../lib/detailTimes.ts";
import type { AiConversation } from "../lib/useAiConversation.ts";
import { AiStatusNotice } from "./AiStatusNotice.tsx";
import type { AiCite } from "../../shared/contracts/aiStock.ts";
import { AiResultTable, CiteLink } from "./AiResultTable.tsx";
import { useTrade } from "./stock/useTrade.tsx";

export type ChatPick = { packageId: string; trackingNo: string; label: string };

type Cites = { list: readonly AiCite[]; open: (c: AiCite) => void };

function InlineText({ parts, cites }: { parts: Inline[]; cites?: Cites }) {
  const text = (v: string) => (cites ? splitCites(v, cites.list).map((x, i) => (typeof x === "string" ? x : <CiteLink key={i} cite={x} onOpen={cites.open} />)) : v);
  return (
    <>
      {parts.map((p, i) =>
        p.t === "b" ? <strong key={i}>{text(p.v)}</strong> : p.t === "code" ? <code key={i}>{p.v}</code> : <span key={i}>{text(p.v)}</span>,
      )}
    </>
  );
}

export function Answer({ text, cites }: { text: string; cites?: Cites }) {
  return (
    <div className="ai-chat-answer">
      {parseBlocks(text).map((b, i) =>
        b.kind === "p" ? (
          <p key={i}>
            <InlineText parts={b.parts} cites={cites} />
          </p>
        ) : b.kind === "ul" ? (
          <ul key={i}>
            {b.items.map((it, j) => (
              <li key={j}>
                <InlineText parts={it} cites={cites} />
              </li>
            ))}
          </ul>
        ) : (
          <ol key={i}>
            {b.items.map((it, j) => (
              <li key={j}>
                <InlineText parts={it} cites={cites} />
              </li>
            ))}
          </ol>
        ),
      )}
    </div>
  );
}

/** 回答下面的小图标（线条，跟着文字颜色） */
const ICON = {
  copy: "M9 9h10v10H9z M5 15V5h10",
  regen: "M20 11a8 8 0 1 0-2.3 5.7 M20 4v7h-7",
  up: "M7 11v9H4v-9z M7 11l4-7a2 2 0 0 1 3 2l-1 4h5a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 16.8 20H7",
  down: "M7 13V4H4v9z M7 13l4 7a2 2 0 0 0 3-2l-1-4h5a2 2 0 0 0 2-2.3l-1.2-6A2 2 0 0 0 16.8 4H7",
};
export function Icon({ d }: { d: string }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** 灰色「已查询」折叠条：点开看每次查询的参数、条数和耗时 */
export function ToolFold({ m }: { m: { tools: { label: string }[]; calls?: ToolTrace[]; durationMs?: number } }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const has = Boolean(m.calls?.length);
  return (
    <div className="ai-chat-fold">
      <button type="button" className="ai-chat-tools" aria-expanded={has ? open : undefined} aria-controls={has ? id : undefined} onClick={() => has && setOpen((v) => !v)}>
        <span>{toolSummary(m)}</span>
        {has ? <span aria-hidden="true">{open ? "▴" : "▾"}</span> : null}
      </button>
      {has && open ? (
        <div id={id} className="ai-chat-trace">
          {m.calls!.map((c, i) => (
            <code key={i}>{traceLine(c)}</code>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** 紧凑表格卡：商品 / 单号 · 阶段 / 停更 · 预计送达 ›；点一行打开运单详情 */
export function RefTable({ refs, onOpen }: { refs: ChatRef[]; onOpen?: (packageId: string) => void }) {
  return (
    <div className="ai-chat-refs" role="list">
      {refs.map((r) => (
        <button key={r.packageId} type="button" role="listitem" className="ai-chat-ref" onClick={() => onOpen?.(r.packageId)} title="打开运单详情">
          <span className="ai-chat-ref-main">
            <strong>{r.label}</strong>
            <code>{r.trackingNo}</code>
          </span>
          <span className="ai-chat-ref-state">
            <span className="ai-tag">{r.stage}</span>
            {r.staleHours ? <span className="ai-tag" data-tone="warn">停更 {r.staleHours} 小时</span> : null}
          </span>
          <span className="ai-chat-ref-eta">
            {r.eta ? `预计 ${r.eta}` : "预计 —"}
            <span aria-hidden="true"> ›</span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** 小型横向条形图：按阶段分布 */
export function StageBars({ data }: { data: Breakdown }) {
  const total = data.reduce((n, d) => n + d.count, 0) || 1;
  const text = data.map((d) => `${d.label} ${d.count} 票`).join(" / ");
  return (
    <div className="ai-chat-bars">
      <div className="ai-chat-bar" role="img" aria-label={`按阶段：${text}`}>
        {data.map((d, i) => (
          <span key={d.label} data-i={i % 4} style={{ width: `${((d.count / total) * 100).toFixed(1)}%` }} title={`${d.label} ${d.count} 票`} />
        ))}
      </div>
      <p className="field-hint">按阶段：{text}</p>
    </div>
  );
}

/**
 * 一段对话的消息：问题、回答（已查询条、正文、运单表、条形图、出处、确认卡）、
 * 回答下面的复制 / 重新生成 / 有用 / 没用、等待中、出错提示。
 */
export function AiMessageList({
  c,
  disabled,
  onOpenShipment,
  onOpenLogs,
}: {
  c: AiConversation;
  disabled: boolean;
  onOpenShipment?: (packageId: string) => void;
  onOpenLogs?: () => void;
}) {
  const lastId = c.session.messages.at(-1)?.id;
  // v3 P5 点出处（哪一笔卖出、哪一件）直接开库存和卖出的抽屉
  const trade = useTrade({ notify: (text, tone) => c.notify?.(text, tone ?? "ok") });
  const openCite = (x: AiCite) => (x.kind === "sale" ? trade.openSale(x.id) : trade.open({ kind: "unit", id: x.id }));
  return (
    <>
          {c.session.messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="ai-chat-msg" data-role="user">
                <p>{m.content}</p>
              </div>
            ) : (
              <div key={m.id} className="ai-chat-turn">
                <div className="ai-chat-msg" data-role="assistant">
                  {m.tools.length ? <ToolFold m={m} /> : null}
                  <Answer text={m.content} cites={m.cites?.length ? { list: m.cites, open: openCite } : undefined} />
                  {m.tables?.map((t, i) => <AiResultTable key={i} table={t} cites={m.cites ?? []} onOpen={openCite} />)}
                  {m.refs.length ? <RefTable refs={m.refs} onOpen={onOpenShipment} /> : null}
                  {m.breakdown?.length ? <StageBars data={m.breakdown} /> : null}
                  {m.sources?.length ? (
                    <p className="ai-chat-sources">
                      {m.sources.map((s) => (
                        <span key={s} className="ai-ref-tag">
                          [{s}]
                        </span>
                      ))}
                    </p>
                  ) : null}
                  {m.actions.map((a) => (
                    <ActionCard
                      key={a.id}
                      action={a}
                      state={m.actionState[a.id] ?? { status: "pending" }}
                      onConfirm={() => c.confirm(m.id, a)}
                      onCancel={() => c.cancel(m.id, a)}
                      onUndo={(logId) => void c.undo(m.id, a, logId)}
                    />
                  ))}
                  {m.fallbackFrom ? <p className="ai-chat-meta">本次由备用模型 {modelLabel(m.model)} 生成</p> : null}
                </div>
                <div className="ai-chat-msg-actions">
                  <button type="button" className="ai-icon-btn" aria-label="复制回复" title="复制" onClick={() => void c.copy(m.content)}>
                    <Icon d={ICON.copy} />
                  </button>
                  {m.id === lastId ? (
                    <button
                      type="button"
                      className="ai-icon-btn"
                      aria-label="重新生成"
                      title="重新生成"
                      disabled={c.busy || disabled}
                      onClick={() => c.regenerate(m.id)}
                    >
                      <Icon d={ICON.regen} />
                    </button>
                  ) : null}
                  {m.logId ? (
                    <>
                      <button
                        type="button"
                        className="ai-icon-btn"
                        aria-label="有用"
                        title="有用"
                        aria-pressed={m.feedback === "up"}
                        onClick={() => void c.feedback(m, "up")}
                      >
                        <Icon d={ICON.up} />
                      </button>
                      <button
                        type="button"
                        className="ai-icon-btn"
                        aria-label="没用"
                        title="没用"
                        aria-pressed={m.feedback === "down"}
                        onClick={() => void c.feedback(m, "down")}
                      >
                        <Icon d={ICON.down} />
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            ),
          )}
          {c.pending ? (
            <div className="ai-chat-msg" data-role="assistant" aria-busy="true">
              <p className="ai-chat-thinking">正在查看板数据…</p>
            </div>
          ) : null}
          {c.error ? (
            <AiStatusNotice
              notice={{
                kind: "error",
                message: c.error.err.message,
                canFallback: Boolean(c.error.err.fallback),
                saved: true,
              }}
              onRetry={() => c.retry()}
              onUseFallback={() => c.retry(true)}
              onOpenLogs={onOpenLogs}
            />
          ) : null}
          {trade.panel}
    </>
  );
}

export function PickPanel({ list, onPick, onClose }: { list: ChatPick[]; onPick: (p: ChatPick) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const hits = pickShipments(list, q);
  return (
    <div className="ai-chat-pop ai-chat-pick" role="dialog" aria-label="引用运单">
      <div className="ai-chat-pop-head">
        <input
          autoFocus
          type="search"
          value={q}
          placeholder="搜单号或商品名"
          aria-label="搜单号或商品名"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && hits[0]) {
              e.preventDefault();
              onPick(hits[0]);
            }
          }}
        />
        <button type="button" className="ai-link" onClick={onClose}>
          收起
        </button>
      </div>
      {hits.length === 0 ? (
        <p className="field-hint">{list.length ? "没有匹配的运单" : "看板里还没有运单"}</p>
      ) : (
        <ul>
          {hits.map((p) => (
            <li key={p.packageId}>
              <button type="button" className="ai-chat-pop-item" onClick={() => onPick(p)}>
                <code>{p.trackingNo}</code>
                <span>{p.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ActionCard({
  action,
  state,
  onConfirm,
  onCancel,
  onUndo,
}: {
  action: ChatAction;
  state: ActionState;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
  onUndo: (logId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const body: ReactNode = (
    <>
      建议创建待办：{action.dueAt ? <strong className="tabular-nums">{mdTime(action.dueAt)} </strong> : null}
      {action.title}
      {action.trackingNo ? (
        <>
          {" "}
          · 关联 <code>{action.trackingNo}</code>
        </>
      ) : null}
    </>
  );
  return (
    <div className="ai-chat-action" data-status={state.status}>
      <p>
        <span aria-hidden="true">☑ </span>
        {body}
      </p>
      {state.status === "pending" ? (
        <div className="ai-explain-task-actions">
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={onCancel}>
            忽略
          </button>
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onConfirm().finally(() => setBusy(false));
            }}
          >
            创建待办
          </button>
          {state.error ? <span className="ai-error-text">{state.error}</span> : null}
        </div>
      ) : state.status === "created" ? (
        <p className="ai-explain-task-done">
          ✓ 已创建
          {state.logId ? (
            <button type="button" className="ai-link" onClick={() => onUndo(state.logId!)}>
              撤销
            </button>
          ) : null}
        </p>
      ) : (
        <p className="field-hint">{state.status === "undone" ? "已撤销" : "已忽略"}</p>
      )}
    </div>
  );
}
