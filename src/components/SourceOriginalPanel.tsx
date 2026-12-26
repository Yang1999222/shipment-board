import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import type { MailRef } from "../../shared/contracts/mailRef.ts";
import { MISMATCH_NOTE, hasMismatch, plainLinks, senderParts } from "../../shared/domain/mailLinks.ts";
import { mailProvider } from "../../shared/domain/mailSources.ts";
import { senderDomains } from "../../shared/domain/mailCompanies.ts";
import { NEEDS_SAFETY } from "../../shared/domain/needsAction.ts";
import type { ApiReviewItem } from "../lib/reviewApi.ts";
import {
  buildSourceOriginalFromReview,
  fetchSourceRecord,
  originalText,
  sourceOriginalOfMail,
  type SourceOriginalView,
} from "../lib/sourceOriginal.ts";
import { dateTimeFormat } from "../lib/intlCache.ts";
import { boardKeys } from "../queries/boardData.ts";
import { MailLinks } from "./MailLinks.tsx";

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

/** 看原信（mail），或看核实项的来源（review，Notion 导入的等）。原文里的网址只写通向哪里，不能点。 */
export function SourceOriginalPanel({
  mail,
  review,
  onClose,
  onOpenReview,
}: {
  mail?: MailRef | null;
  review?: Partial<ApiReviewItem> | null;
  onClose: () => void;
  onOpenReview?: (reviewItemId: string) => void;
}) {
  const seed = useMemo(() => (mail ? sourceOriginalOfMail(mail) : buildSourceOriginalFromReview(review)), [mail, review]);
  const sourceRecordId = seed.sourceRecordId || "";
  const record = useQuery({
    queryKey: boardKeys.sourceRecord(sourceRecordId),
    queryFn: () => fetchSourceRecord(sourceRecordId),
    enabled: Boolean(sourceRecordId),
    staleTime: Infinity,
    retry: false,
  });
  const loading = Boolean(sourceRecordId) && record.isPending;
  const src = record.data?.ok ? record.data.source : undefined;
  const failed = record.isError || (record.data && !src);
  const msg = failed ? record.data?.message || "原文没取到，关掉再打开试试。" : "";

  /** 先用手上有的，取到原文再换。 */
  const view: SourceOriginalView = useMemo(() => {
    if (!src) return seed;
    return { ...seed, kind: "mail", title: src.subject || seed.title };
  }, [seed, src]);
  const body = src ? originalText(src.rawText, src.linkHosts) : plainLinks(view.body);
  /** 要你办的信（传资料、付钱）最容易被冒充：不管从哪儿打开，都写提醒和发件邮箱的域名 */
  const needs = Boolean(review?.needs || src?.needs);
  const sender = src?.sender ?? mail?.sender;
  const from = senderParts(sender);
  const domains = senderDomains(sender);
  const hosts = [...new Set((src?.linkHosts ?? "").split(/\s+/).filter(Boolean))];
  const receivedAt = src?.receivedAt ?? mail?.at;
  const box = mail?.boxes.length === 1 ? mailProvider(mail.boxes[0])?.name : undefined;

  // 开在抽屉上面：Esc 只关这一层，焦点回到打开它的按钮
  const closeRef = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      prev?.focus?.();
    };
  }, []);

  if (!mail && !review) return null;

  return createPortal(
    <div
      className="source-overlay"
      role="presentation"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="source-panel" role="dialog" aria-modal="true" aria-labelledby="source-original-title">
        <div className="source-panel-head">
          <div>
            <p className="source-kind">
              {view.kind === "mail" ? "原邮件" : view.kind === "notion" ? "Notion 原页快照" : "原文快照"}
            </p>
            <h3 id="source-original-title">{plainLinks(view.title)}</h3>
          </div>
          <button ref={closeRef} type="button" className="btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        {view.kind === "mail" ? (
          <dl className="source-facts">
            <div>
              <dt>发件人</dt>
              <dd>
                {from ? <><b>{from.address}</b>{from.name ? <small>自称「{plainLinks(from.name)}」</small> : null}</> : loading ? "…" : "没记下来（存得早的信没有这一项）"}
              </dd>
            </div>
            {receivedAt ? <div><dt>收到</dt><dd>{formatShanghai(receivedAt)}{box ? ` · ${box}` : ""}</dd></div> : null}
            {hosts.length ? <div><dt>链接通向</dt><dd>{hosts.slice(0, 6).join("、")}{hosts.length > 6 ? ` 等 ${hosts.length} 个网站` : ""}</dd></div> : null}
          </dl>
        ) : view.meta.length ? (
          <div className="source-meta">
            {view.meta.map((line) => (
              <span key={line}>{line}</span>
            ))}
          </div>
        ) : null}

        <div className="source-actions">
          {mail ? <MailLinks mail={mail} read={false} /> : null}
          {view.externalUrl ? (
            <a className="btn-secondary" href={view.externalUrl} target="_blank" rel="noreferrer">
              {view.externalLabel || "打开原文件"}
            </a>
          ) : null}
          {view.reviewId && onOpenReview ? (
            <button type="button" className="btn-secondary" onClick={() => onOpenReview(view.reviewId!)}>
              去核实队列
            </button>
          ) : null}
        </div>

        {needs ? (
          <p className="source-safety">
            {NEEDS_SAFETY}。{domains.length ? `这封信是用 ${domains.join("、")} 的邮箱发来的。` : loading ? "" : "这封信没记下发件人。"}
          </p>
        ) : null}
        {msg ? (
          <p className="form-msg form-msg-error" role="alert">
            {msg}
          </p>
        ) : null}
        {loading ? (
          <p className="form-msg" role="status">
            正在打开原信…
          </p>
        ) : failed && mail ? null : (
          <>
            <pre className="source-body">{body || "（无正文）"}</pre>
            {view.kind === "mail" ? <p className="field-hint">网址只写出它通向哪个网站，不能点。发件人的名字可以随便写，认真假看地址。{hasMismatch(body) ? MISMATCH_NOTE : ""}</p> : null}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
