import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { hideLinks, NEEDS_SAFETY } from "../../shared/domain/needsAction.ts";
import type { ApiReviewItem } from "../lib/reviewApi.ts";
import {
  buildMailboxOpenLink,
  buildSourceOriginalFromReview,
  fetchSourceRecord,
  readableMailBody,
  type SourceOriginalView,
} from "../lib/sourceOriginal.ts";
import { dateTimeFormat } from "../lib/intlCache.ts";
import { boardKeys } from "../queries/boardData.ts";

function formatShanghai(iso: string | Date | null | undefined): string {
  if (!iso) return "";
  const ms = typeof iso === "string" ? Date.parse(iso) : iso.getTime();
  if (!Number.isFinite(ms)) return String(iso);
  return dateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(new Date(ms))
    .replace(/\//g, "-");
}

export function SourceOriginalPanel({
  review,
  onClose,
  onOpenReview,
}: {
  review: Partial<ApiReviewItem> | null;
  onClose: () => void;
  onOpenReview?: (reviewItemId: string) => void;
}) {
  const seed = useMemo(() => buildSourceOriginalFromReview(review), [review]);
  const sourceRecordId = seed.sourceRecordId || "";
  const record = useQuery({
    queryKey: boardKeys.sourceRecord(sourceRecordId),
    queryFn: () => fetchSourceRecord(sourceRecordId),
    enabled: Boolean(sourceRecordId),
    staleTime: Infinity,
    retry: false,
  });
  const loading = Boolean(sourceRecordId) && record.isPending;
  const fetched = record.data;
  const msg = record.isError
    ? "拉取原文失败，已显示快照。"
    : fetched && (!fetched.ok || !fetched.source)
      ? fetched.message || "拉取原文失败，已显示快照。"
      : "";

  /** The review snapshot, replaced by the mail itself once it is fetched. */
  const view: SourceOriginalView = useMemo(() => {
    if (!fetched?.ok || !fetched.source) return seed;
    const src = fetched.source;
    const readable = readableMailBody(src.rawText);
    const body =
      readable ||
      seed.body ||
      src.subject ||
      "（原文未解析出可读正文；可能是截断的 HTML 样式）";
    const mailbox = buildMailboxOpenLink({
      source: src.source,
      externalId: src.externalId,
      subject: src.subject || seed.title,
    });
    return {
      ...seed,
      kind: "mail",
      title: src.subject || seed.title,
      body,
      mailboxUrl: mailbox?.url || seed.mailboxUrl,
      mailboxLabel: mailbox?.label || seed.mailboxLabel,
      mailboxHint: mailbox?.hint || seed.mailboxHint,
      meta: [
        `来源 ${src.source}`,
        src.receivedAt && `收到 ${formatShanghai(src.receivedAt)}`,
        src.classification && `分类 ${src.classification}`,
        src.externalId && `Message-ID ${src.externalId}`,
        mailbox?.hint,
        !readable && src.rawText ? "提示 原文偏样式/截断，已回退摘要" : "",
      ].filter(Boolean) as string[],
    };
  }, [seed, fetched]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!review) return null;

  return (
    <div
      className="source-overlay"
      role="presentation"
      onClick={onClose}
    >
      <div
        className="source-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="source-original-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="source-panel-head">
          <div>
            <p className="source-kind">
              {view.kind === "mail"
                ? "原邮件"
                : view.kind === "notion"
                  ? "Notion 原页快照"
                  : "原文快照"}
            </p>
            <h3 id="source-original-title">{review.needs ? hideLinks(view.title) : view.title}</h3>
          </div>
          <button type="button" className="btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        {view.meta.length ? (
          <div className="source-meta">
            {view.meta.map((line) => (
              <span key={line}>{line}</span>
            ))}
          </div>
        ) : null}

        <div className="source-actions">
          {view.mailboxUrl ? (
            <a
              className="btn-primary"
              href={view.mailboxUrl}
              target="_blank"
              rel="noreferrer"
              title={view.mailboxHint || undefined}
            >
              {view.mailboxLabel || "在邮箱中打开"}
            </a>
          ) : null}
          {view.externalUrl ? (
            <a
              className="btn-secondary"
              href={view.externalUrl}
              target="_blank"
              rel="noreferrer"
            >
              {view.externalLabel || "打开原文件"}
            </a>
          ) : null}
          {view.reviewId && onOpenReview ? (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => onOpenReview(view.reviewId!)}
            >
              去核实队列
            </button>
          ) : null}
        </div>
        {view.mailboxHint ? (
          <p className="field-hint">{view.mailboxHint}</p>
        ) : null}

        {loading ? (
          <p className="form-msg" role="status">
            正在加载原文…
          </p>
        ) : null}
        {msg ? (
          <p className="form-msg" role="status">
            {msg}
          </p>
        ) : null}

        {/* 要资料、要钱的信最容易被冒充：网址不显示出来，免得照着抄 */}
        {review.needs ? <p className="field-hint">{NEEDS_SAFETY}。信里的网址没有显示。</p> : null}
        <pre className="source-body">{(review.needs ? hideLinks(view.body) : view.body) || "（无正文）"}</pre>
      </div>
    </div>
  );
}
