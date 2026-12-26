import { shanghaiMinute } from "./shanghaiTime.ts";
import { REVIEW_REASON_LABEL, reviewReason, type ApiReviewItem } from "./reviewApi.ts";
import { buildMailboxOpenLink } from "./sourceOriginal.ts";

export type ReviewSourceMail = {
  subject?: string | null;
  source?: string | null;
  /** ISO string from API; Date allowed for in-memory fixtures. */
  receivedAt?: string | Date | null;
  externalId?: string | null;
};

export type ReviewCardView = {
  title: string;
  platform: string;
  trackingNo: string;
  orderNo: string;
  product: string;
  sourceKind: "mail" | "notion" | "manual" | "unknown";
  sourceLabel: string;
  queuedAtMs: number | null;
  queuedAtLabel: string;
  mailAtLabel: string;
  missing: string[];
  hasTracking: boolean;
  hasOrderNo: boolean;
  hasPlatform: boolean;
  snippet: string;
  searchText: string;
  mailboxUrl: string | null;
  mailboxLabel: string | null;
};

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function str(...vals: unknown[]): string {
  for (const v of vals) {
    const s = String(v ?? "").trim();
    if (s) return s;
  }
  return "";
}

function formatShanghai(
  isoOrMs: string | number | Date | null | undefined,
): string {
  if (isoOrMs == null || isoOrMs === "") return "";
  const ms =
    typeof isoOrMs === "number"
      ? isoOrMs
      : isoOrMs instanceof Date
        ? isoOrMs.getTime()
        : Date.parse(String(isoOrMs));
  if (!Number.isFinite(ms)) return String(isoOrMs);
  return shanghaiMinute(ms) || String(isoOrMs);
}

function relativeQueued(ms: number | null, nowMs: number): string {
  if (ms == null) return "入队时间未知";
  const abs = formatShanghai(ms);
  const delta = nowMs - ms;
  if (delta < 60_000) return `刚刚入队 · ${abs}`;
  if (delta < 3600_000) return `${Math.floor(delta / 60_000)} 分钟前入队 · ${abs}`;
  if (delta < 86400_000) {
    return `${Math.floor(delta / 3600_000)} 小时前入队 · ${abs}`;
  }
  if (delta < 7 * 86400_000) {
    return `${Math.floor(delta / 86400_000)} 天前入队 · ${abs}`;
  }
  return `入队 ${abs}`;
}

/** Pull 邮件主题 / 邮件时间 from Notion-style 备注 blobs. */
export function parseMailHintsFromNotes(notes: string): {
  subject: string;
  mailAt: string;
} {
  const subject =
    notes.match(/邮件主题[：:]\s*([^｜|\n]+)/)?.[1]?.trim() || "";
  const mailAt =
    notes.match(/邮件时间[：:]\s*([0-9:\-\s]+)/)?.[1]?.trim() || "";
  return { subject, mailAt };
}

export function buildReviewCard(
  item: ApiReviewItem & { sourceMail?: ReviewSourceMail | null },
  opts?: { nowMs?: number },
): ReviewCardView {
  const nowMs = opts?.nowMs ?? Date.now();
  const proposed = asRecord(item.proposed);
  const flat = asRecord(proposed.flat);
  const pkg = asRecord(proposed.package);
  const mail = asRecord(proposed.mail);
  const sourceMail = item.sourceMail || null;

  const platform = str(
    flat["购物平台"],
    proposed.platform,
    mail.platform,
  );
  const orderNo = str(flat["订单号"], proposed.orderNo);
  const trackingNo = str(
    flat["运单号"],
    pkg.trackingNo,
    proposed.trackingNo,
  );
  const product = str(
    flat["商品名称"],
    Array.isArray(proposed.items) && proposed.items[0]
      ? asRecord(proposed.items[0]).name
      : "",
  );
  const notes = str(flat["备注"], proposed.notes);
  const hints = parseMailHintsFromNotes(notes);
  const subject = str(
    sourceMail?.subject,
    mail.subject,
    hints.subject,
    product,
    notes.split("\n")[0],
  );

  const sourceRaw = str(
    proposed.source,
    sourceMail?.source,
    mail.source,
    item.sourceRecordId ? "mail" : "",
  ).toLowerCase();
  let sourceKind: ReviewCardView["sourceKind"] = "unknown";
  if (
    sourceRaw.includes("notion") ||
    Boolean(flat["同步时间"]) ||
    Boolean(proposed.pageId)
  ) {
    sourceKind = "notion";
  } else if (
    sourceRaw.includes("mail") ||
    sourceRaw === "qq_mail" ||
    sourceRaw === "gmail" ||
    Boolean(item.sourceRecordId) ||
    Boolean(hints.subject)
  ) {
    sourceKind = "mail";
  } else if (sourceRaw === "manual" || item.reason === "manual") {
    sourceKind = "manual";
  }

  const sourceLabel =
    sourceKind === "mail"
      ? sourceRaw === "qq_mail"
        ? "QQ 邮件"
        : sourceRaw === "gmail"
          ? "Gmail"
          : "邮件"
      : sourceKind === "notion"
        ? "Notion 导入"
        : sourceKind === "manual"
          ? "手动"
          : "来源未知";

  const queuedAtMs = item.createdAt ? Date.parse(item.createdAt) : null;
  const queuedOk = queuedAtMs != null && Number.isFinite(queuedAtMs);
  const mailAtLabel = formatShanghai(
    sourceMail?.receivedAt ||
      (mail.receivedAt as string | undefined) ||
      hints.mailAt ||
      (flat["同步时间"] as string | undefined),
  );

  const hasTracking = Boolean(trackingNo);
  const hasOrderNo = Boolean(orderNo);
  const hasPlatform = Boolean(platform) && platform !== "邮件导入";
  const missing: string[] = [];
  if (!hasPlatform) missing.push("缺平台");
  if (!hasOrderNo) missing.push("缺订单号");
  if (!hasTracking) missing.push("缺运单号");
  if (hasTracking && !hasOrderNo) missing.push("仅有运单");

  const title =
    subject ||
    (hasTracking ? `运单 ${trackingNo}` : "") ||
    (hasOrderNo ? `订单 ${orderNo}` : "") ||
    "（无标题）";

  const snippet = notes
    ? notes.replace(/\s+/g, " ").slice(0, 140)
    : "";

  const searchText = [
    title,
    platform,
    trackingNo,
    orderNo,
    product,
    notes,
    item.reason,
    sourceLabel,
    item.id,
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();

  const mailbox = buildMailboxOpenLink({
    source: sourceRaw || sourceMail?.source,
    externalId: sourceMail?.externalId,
    subject: subject || sourceMail?.subject || undefined,
  });

  return {
    title: title.length > 72 ? `${title.slice(0, 71)}…` : title,
    platform,
    trackingNo,
    orderNo,
    product,
    sourceKind,
    sourceLabel,
    queuedAtMs: queuedOk ? queuedAtMs : null,
    queuedAtLabel: relativeQueued(queuedOk ? queuedAtMs : null, nowMs),
    mailAtLabel: mailAtLabel ? `邮件/同步 ${mailAtLabel}` : "",
    missing,
    hasTracking,
    hasOrderNo,
    hasPlatform,
    snippet,
    searchText,
    mailboxUrl: mailbox?.url || null,
    mailboxLabel: mailbox?.label || null,
  };
}

/** Compact title for 今日待办 rows linked to a review item. */
export function buildReviewTaskTitle(input: {
  reason: string;
  proposed?: unknown;
  sourceMail?: ReviewSourceMail | null;
}): string {
  const reasonLabel = REVIEW_REASON_LABEL[input.reason] || input.reason;
  const card = buildReviewCard({
    id: "preview",
    reason: input.reason,
    candidates: [],
    proposed: input.proposed ?? {},
    sourceRecordId: null,
    status: "open",
    resolution: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: new Date().toISOString(),
    sourceMail: input.sourceMail,
  });
  const subject =
    card.title && card.title !== "（无标题）" ? card.title : "";
  const bits = [reasonLabel, subject, card.trackingNo && `运单 ${card.trackingNo}`]
    .filter(Boolean);
  // reason + subject is enough; drop duplicate tracking if already in subject
  const title =
    subject && card.trackingNo && subject.includes(card.trackingNo)
      ? `${reasonLabel} · ${subject}`
      : bits.join(" · ");
  return title.length > 140 ? `${title.slice(0, 139)}…` : title;
}

export function filterReviewCards(
  items: Array<ApiReviewItem & { sourceMail?: ReviewSourceMail | null }>,
  opts: {
    reason?: string;
    facet?: "all" | "has_tracking" | "no_tracking" | "mail" | "notion";
    query?: string;
    nowMs?: number;
  },
): Array<{ item: ApiReviewItem; card: ReviewCardView }> {
  const q = (opts.query || "").trim().toLowerCase();
  const reason = opts.reason || "all";
  const facet = opts.facet || "all";
  const rows = items
    .filter((i) => i.status === "open")
    .map((item) => ({
      item,
      card: buildReviewCard(item, { nowMs: opts.nowMs }),
    }))
    .filter(({ item, card }) => {
      if (reason !== "all" && reviewReason(item) !== reason) return false;
      if (facet === "has_tracking" && !card.hasTracking) return false;
      if (facet === "no_tracking" && card.hasTracking) return false;
      if (facet === "mail" && card.sourceKind !== "mail") return false;
      if (facet === "notion" && card.sourceKind !== "notion") return false;
      if (q && !card.searchText.includes(q)) return false;
      return true;
    })
    .sort((a, b) => {
      const ta = a.card.queuedAtMs || 0;
      const tb = b.card.queuedAtMs || 0;
      return tb - ta;
    });
  return rows;
}
