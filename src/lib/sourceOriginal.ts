import type { MailRef } from "../../shared/contracts/mailRef.ts";
import type { ApiReviewItem } from "./reviewApi.ts";
import { parseMailHintsFromNotes } from "./reviewCard.ts";
import { boardFetch } from "./boardFetch.ts";
import { plainLinks } from "../../shared/domain/mailLinks.ts";
import { stripTags } from "../../shared/domain/stripTags.ts";

export type SourceOriginalView = {
  kind: "mail" | "notion" | "notes" | "empty";
  title: string;
  body: string;
  meta: string[];
  externalUrl: string | null;
  externalLabel: string | null;
  sourceRecordId: string | null;
  reviewId: string | null;
};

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

/** 存成网页的信：去掉标签以前，先把链接的去处写到文字后面，写成「文字 [网址]」，和收信时转成的文字一样。hosts = 这些链接的域名。 */
function keepLinkTargets(html: string): { text: string; hosts: string } {
  const close = /<\/a\b/gi;
  const hosts: string[] = [];
  let out = "";
  let pos = 0;
  for (const m of html.matchAll(/<a\s([^<>]*)>/gi)) {
    if (m.index < pos) continue;
    const start = m.index + m[0].length;
    close.lastIndex = start;
    const end = close.exec(html)?.index;
    if (end === undefined) break;
    const href = /\bhref\s?=\s?(?:"([^"]*)"|'([^']*)'|([^\s"']+))/i.exec(m[1]!);
    const url = (href?.[1] ?? href?.[2] ?? href?.[3] ?? "").trim();
    if (!/^https?:\/\/[^\s[\]]+$/i.test(url)) continue;
    hosts.push(/^https?:\/\/([a-z0-9.-]*)/i.exec(url)![1]!);
    out += `${html.slice(pos, start)}${stripTags(html.slice(start, end)).replace(/\s+/g, " ").trim()} [${url}] `;
    pos = end;
  }
  return { text: out + html.slice(pos), hosts: hosts.join(" ") };
}

/** 看原信时显示的正文：去掉排版，网址只写通向哪个网站。linkHosts = 收信时记下的真链接的域名，用来和图片分开。 */
export function originalText(raw: string | null | undefined, linkHosts?: string | null): string {
  const { text, hosts } = keepLinkTargets(raw ?? "");
  return plainLinks(readableMailBody(text), `${linkHosts ?? ""} ${hosts}`) || (raw ? "（原文只剩排版样式，读不出正文）" : "这封信没存原文。");
}

/** 打开一封信时先显示的样子；正文另外去取。 */
export function sourceOriginalOfMail(mail: MailRef): SourceOriginalView {
  return { kind: "mail", title: mail.subject || "没有标题的信", body: "", meta: [], externalUrl: null, externalLabel: null, sourceRecordId: mail.id, reviewId: null };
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
  sender: string | null;
  /** 信里链接通向的域名，空格隔开，会重复 */
  linkHosts: string | null;
  storageUri: string | null;
  rawText: string | null;
  classification: string | null;
  processStatus: string;
  /** 要人去办事的信（传资料、付钱）：打开时要写提醒 */
  needs: boolean;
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
