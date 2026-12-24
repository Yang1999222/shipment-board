import type { ApiReviewItem } from "./reviewApi.ts";
import { parseMailHintsFromNotes } from "./reviewCard.ts";
import { boardFetch } from "./boardFetch.ts";
import { stripTags } from "../../shared/domain/stripTags.ts";

export type MailboxOpenLink = {
  url: string;
  label: string;
  hint?: string;
};

export type SourceOriginalView = {
  kind: "mail" | "notion" | "notes" | "empty";
  title: string;
  body: string;
  meta: string[];
  externalUrl: string | null;
  externalLabel: string | null;
  /** Deep-link into Gmail / QQ mailbox for the original message. */
  mailboxUrl: string | null;
  mailboxLabel: string | null;
  mailboxHint: string | null;
  sourceRecordId: string | null;
  reviewId: string | null;
};

/** Strip surrounding angle brackets from RFC Message-ID. */
export function normalizeMessageId(raw: string | null | undefined): string {
  return String(raw || "")
    .trim()
    .replace(/^<|>$/g, "");
}

/**
 * Build a one-click link into the provider webmail (needs the user already
 * logged in on that browser). Gmail can target rfc822 Message-ID; QQ falls
 * back to subject search / inbox home.
 */
export function buildMailboxOpenLink(input: {
  source?: string | null;
  externalId?: string | null;
  subject?: string | null;
}): MailboxOpenLink | null {
  const source = String(input.source || "")
    .trim()
    .toLowerCase();
  const externalId = String(input.externalId || "").trim();
  const subject = String(input.subject || "").trim();
  const isUidFallback = /^(?:uid-\d+|nomid-[0-9a-f]+)$/i.test(externalId);
  const messageId = !isUidFallback ? normalizeMessageId(externalId) : "";

  const isGmail =
    source === "gmail" || source.includes("gmail") || source === "google";
  const isQq =
    source === "qq_mail" ||
    source === "qq" ||
    source.includes("qq_mail") ||
    source.includes("qqmail");

  if (isGmail) {
    if (messageId) {
      return {
        url: `https://mail.google.com/mail/u/0/#search/rfc822msgid:${encodeURIComponent(messageId)}`,
        label: "在 Gmail 中打开这封信",
        hint: "需已登录对应 Gmail 账号",
      };
    }
    if (subject) {
      return {
        url: `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(subject)}`,
        label: "在 Gmail 中按主题搜索",
        hint: "无 Message-ID 时按主题定位",
      };
    }
    return {
      url: "https://mail.google.com/mail/",
      label: "打开 Gmail",
    };
  }

  if (isQq) {
    if (subject) {
      return {
        url: `https://mail.qq.com/cgi-bin/mail_list?folderid=all&page=0&s=search&keyword=${encodeURIComponent(subject)}`,
        label: "在 QQ 邮箱中搜索这封信",
        hint: "需已登录 QQ 邮箱；按主题搜索定位",
      };
    }
    return {
      url: "https://mail.qq.com/",
      label: "打开 QQ 邮箱",
      hint: messageId
        ? `可在邮箱内搜索 Message-ID：${messageId}`
        : "需已登录 QQ 邮箱",
    };
  }

  // Generic IMAP / unknown provider: subject search is not portable.
  if (source.includes("mail") || source === "imap") {
    return null;
  }
  return null;
}

export function notionPageUrl(pageId: string | null | undefined): string | null {
  const raw = String(pageId || "").trim();
  if (!raw) return null;
  const id = raw.replace(/-/g, "");
  if (!/^[a-f0-9]{32}$/i.test(id)) return null;
  return `https://www.notion.so/${id}`;
}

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

function looksLikeCssOnly(text: string): boolean {
  const braces = (text.match(/[{}]/g) || []).length;
  const chinese = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinWords = (text.match(/\b[a-z]{3,}\b/gi) || []).length;
  if (braces >= 12 && chinese < 10) return true;
  if (/^\s*body\s*\{/i.test(text) && chinese < 10) return true;
  if (braces >= 8 && latinWords > 40 && chinese < 10) return true;
  return false;
}

/** 有没有标签：「<」加字母，后面某处有「>」。 */
function hasTag(text: string): boolean {
  const at = text.search(/<\/?[a-z]/i);
  return at >= 0 && text.lastIndexOf(">") > at;
}

function stripTagBlock(html: string, tag: string): string {
  const lower = html.toLowerCase();
  const open = `<${tag}`;
  const close = `</${tag}`;
  let out = "";
  let pos = 0;
  while (pos < html.length) {
    const start = lower.indexOf(open, pos);
    if (start < 0) {
      out += html.slice(pos);
      break;
    }
    const nextCh = lower[start + open.length];
    if (
      nextCh !== undefined &&
      nextCh !== ">" &&
      nextCh !== "/" &&
      nextCh !== " " &&
      nextCh !== "\t" &&
      nextCh !== "\r" &&
      nextCh !== "\n"
    ) {
      out += html.slice(pos, start + open.length);
      pos = start + open.length;
      continue;
    }
    const openEnd = html.indexOf(">", start + open.length);
    if (openEnd < 0) {
      out += html.slice(pos, start);
      break;
    }
    out += html.slice(pos, start) + " ";
    if (html[openEnd - 1] === "/") {
      pos = openEnd + 1;
      continue;
    }
    let closeSearch = openEnd + 1;
    let closedAt = -1;
    while (closeSearch < html.length) {
      const c = lower.indexOf(close, closeSearch);
      if (c < 0) break;
      const cAfter = c + close.length;
      const cCh = lower[cAfter];
      if (cCh === ">" || cCh === " " || cCh === "\t" || cCh === "\r" || cCh === "\n") {
        const cEnd = html.indexOf(">", cAfter);
        if (cEnd >= 0) closedAt = cEnd + 1;
        break;
      }
      closeSearch = cAfter;
    }
    if (closedAt < 0) break;
    pos = closedAt;
  }
  return out;
}

/** Prefer readable text when IMAP stored HTML-ish bodies. */
export function readableMailBody(raw: string | null | undefined): string {
  const text = String(raw || "").trim();
  if (!text) return "";
  if (looksLikeCssOnly(text) && !hasTag(text)) {
    // Truncated Campaign Monitor stylesheet with no message body.
    return "";
  }
  if (!hasTag(text) && !/^\s*body\s*\{/i.test(text)) {
    return text;
  }
  let out = stripTagBlock(stripTagBlock(text, "script"), "style")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<\/li>/gi, "\n");
  out = stripTags(out)
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"');
  out = out
    .replace(/(?<![ \t])[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  if (looksLikeCssOnly(out)) return "";
  return out;
}

/** Build a local preview from the review payload before/without fetching mail source. */
export function buildSourceOriginalFromReview(
  review: Partial<ApiReviewItem> | null | undefined,
): SourceOriginalView {
  if (!review) {
    return {
      kind: "empty",
      title: "无原文件",
      body: "",
      meta: [],
      externalUrl: null,
      externalLabel: null,
      mailboxUrl: null,
      mailboxLabel: null,
      mailboxHint: null,
      sourceRecordId: null,
      reviewId: null,
    };
  }
  const proposed = asRecord(review.proposed);
  const flat = asRecord(proposed.flat);
  const mail = asRecord(proposed.mail);
  const sourceMail = asRecord(review.sourceMail);
  const pageId = str(proposed.pageId);
  const notionUrl = notionPageUrl(pageId);
  const sourceRecordId = str(
    review.sourceRecordId,
    proposed.sourceRecordId,
  ) || null;
  const notes = str(flat["备注"], proposed.notes);
  const hints = parseMailHintsFromNotes(notes);
  const title = str(
    sourceMail.subject,
    mail.subject,
    hints.subject,
    flat["商品名称"],
    proposed.notes,
    "原文件",
  );
  const body = notes || str(mail.subject);
  const sourceName = str(sourceMail.source, mail.source, proposed.source);
  const mailbox = buildMailboxOpenLink({
    source: sourceName,
    externalId: str(sourceMail.externalId, mail.externalId),
    subject: title !== "原文件" ? title : str(sourceMail.subject, mail.subject),
  });
  const meta = [
    sourceName && `来源 ${sourceName}`,
    str(flat["运单号"]) && `运单 ${flat["运单号"]}`,
    str(flat["订单号"], proposed.orderNo) &&
      `订单 ${str(flat["订单号"], proposed.orderNo)}`,
    pageId && `Notion ${pageId.slice(0, 8)}…`,
  ].filter(Boolean) as string[];

  if (sourceRecordId) {
    return {
      kind: "mail",
      title,
      body,
      meta,
      externalUrl: notionUrl,
      externalLabel: notionUrl ? "打开 Notion 页" : null,
      mailboxUrl: mailbox?.url || null,
      mailboxLabel: mailbox?.label || null,
      mailboxHint: mailbox?.hint || null,
      sourceRecordId,
      reviewId: review.id || null,
    };
  }
  if (notionUrl || String(proposed.source || "").includes("notion")) {
    return {
      kind: "notion",
      title,
      body: body || "（Notion 导入项；正文来自快照备注）",
      meta,
      externalUrl: notionUrl,
      externalLabel: notionUrl ? "打开 Notion 原页" : null,
      mailboxUrl: null,
      mailboxLabel: null,
      mailboxHint: null,
      sourceRecordId: null,
      reviewId: review.id || null,
    };
  }
  return {
    kind: body ? "notes" : "empty",
    title,
    body: body || "没有可展示的原文。",
    meta,
    externalUrl: null,
    externalLabel: null,
    mailboxUrl: mailbox?.url || null,
    mailboxLabel: mailbox?.label || null,
    mailboxHint: mailbox?.hint || null,
    sourceRecordId: null,
    reviewId: review.id || null,
  };
}

export type ApiSourceRecord = {
  id: string;
  source: string;
  externalId: string;
  receivedAt: string;
  subject: string | null;
  storageUri: string | null;
  rawText: string | null;
  classification: string | null;
  processStatus: string;
};

export async function fetchSourceRecord(
  id: string,
): Promise<{ ok: boolean; source?: ApiSourceRecord; message?: string }> {
  const res = await boardFetch(`/api/mail/sources/${encodeURIComponent(id)}`, { cache: "no-store" });
  const data = (await res.json()) as {
    ok?: boolean;
    source?: ApiSourceRecord;
    message?: string;
  };
  if (!res.ok) {
    return { ok: false, message: data.message || `HTTP ${res.status}` };
  }
  return { ok: true, source: data.source };
}
