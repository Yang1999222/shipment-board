/**
 * v2.53.0 AI 系统状态提示（Stitch「AI 系统状态提示 · 四种状态」）：
 *  ① 未配置模型（中性）② 预算用完（琥珀，80% 时先提醒）③ 备用模型已接管（次色细横幅）
 *  ④ 服务商出错（红：重试 / 换用备用模型 / 查看日志，「你的问题已保存」）。
 * 设置页、以后的对话抽屉和运单 AI 解读都用这一个组件。
 */
import { cny } from "../lib/aiApi.ts";

export type AiNotice =
  | { kind: "unconfigured" }
  | { kind: "budget_warn"; spent: number; limit: number }
  | { kind: "budget_exhausted"; spent: number; limit: number; resumeLabel: string }
  | { kind: "fallback"; from: string; to: string }
  | { kind: "error"; message: string; canFallback?: boolean; saved?: boolean };

export function AiStatusNotice({
  notice,
  onOpenSettings,
  onOpenLogs,
  onRetry,
  onUseFallback,
  onSwitchBack,
  onLearnMore,
}: {
  notice: AiNotice;
  onOpenSettings?: () => void;
  onOpenLogs?: () => void;
  onRetry?: () => void;
  onUseFallback?: () => void;
  onSwitchBack?: () => void;
  onLearnMore?: () => void;
}) {
  if (notice.kind === "unconfigured") {
    return (
      <div className="ai-notice" data-kind="unconfigured" role="status">
        <span className="ai-notice-icon" aria-hidden="true">
          <BotGlyph />
        </span>
        <div className="ai-notice-copy">
          <strong>还没有接入 AI 模型</strong>
          <span>接入后可以问包裹、订单和账单</span>
        </div>
        <div className="ai-notice-actions">
          {onOpenSettings ? (
            <button type="button" className="btn-primary btn-sm" onClick={onOpenSettings}>
              去设置 · AI 模型
            </button>
          ) : null}
          {onLearnMore ? (
            <button type="button" className="ai-link" onClick={onLearnMore}>
              了解数据如何处理
            </button>
          ) : null}
        </div>
      </div>
    );
  }
  if (notice.kind === "budget_warn" || notice.kind === "budget_exhausted") {
    const done = notice.kind === "budget_exhausted";
    return (
      <div className="ai-notice" data-kind={notice.kind} role={done ? "alert" : "status"}>
        <span className="ai-notice-icon" aria-hidden="true">
          <WalletGlyph />
        </span>
        <div className="ai-notice-copy">
          <strong className="tabular">
            {done
              ? `本月 AI 预算已用完 · ${cny(notice.spent)} / ${notice.limit} · 已自动暂停`
              : `本月 AI 费用已用 ${Math.floor((notice.spent / notice.limit) * 100)}% · ${cny(notice.spent)} / ${notice.limit}`}
          </strong>
          <span>{done ? `${notice.resumeLabel}自动恢复 · 本地模型不受影响` : "用到上限后云端模型会自动暂停，本地模型不受影响"}</span>
        </div>
        {onOpenSettings ? (
          <div className="ai-notice-actions">
            <button type="button" className="btn-ghost btn-sm" onClick={onOpenSettings}>
              提高上限
            </button>
          </div>
        ) : null}
      </div>
    );
  }
  if (notice.kind === "fallback") {
    return (
      <div className="ai-notice ai-notice-thin" data-kind="fallback" role="status">
        <span className="ai-notice-copy">
          {notice.from} 暂时不可用，已切换到 {notice.to}
        </span>
        {onSwitchBack ? (
          <button type="button" className="ai-link" onClick={onSwitchBack}>
            切回
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <div className="ai-notice" data-kind="error" role="alert">
      <span className="ai-notice-icon" aria-hidden="true">
        <ErrorGlyph />
      </span>
      <div className="ai-notice-copy">
        <strong className="tabular">请求失败：{notice.message}</strong>
        {notice.saved ? <span>你的问题已保存，不会丢失</span> : null}
      </div>
      <div className="ai-notice-actions">
        {onRetry ? (
          <button type="button" className="btn-ghost btn-sm danger" onClick={onRetry}>
            重试
          </button>
        ) : null}
        {notice.canFallback && onUseFallback ? (
          <button type="button" className="btn-ghost btn-sm" onClick={onUseFallback}>
            换用备用模型
          </button>
        ) : null}
        {onOpenLogs ? (
          <button type="button" className="btn-ghost btn-sm" onClick={onOpenLogs}>
            查看日志
          </button>
        ) : null}
      </div>
    </div>
  );
}

const svg = { viewBox: "0 0 24 24", width: 18, height: 18, fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" } as const;

function BotGlyph() {
  return (
    <svg {...svg}>
      <rect x="4" y="8" width="16" height="12" rx="3" />
      <path d="M12 4v4M9 14h.01M15 14h.01" />
    </svg>
  );
}

function WalletGlyph() {
  return (
    <svg {...svg}>
      <path d="M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a1 1 0 0 1-1-1V7zM4 7l11-3v3" />
      <circle cx="16" cy="13.5" r="1" />
    </svg>
  );
}

function ErrorGlyph() {
  return (
    <svg {...svg}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v6M12 16.5h.01" />
    </svg>
  );
}
