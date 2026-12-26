/**
 * 信的正文。有的信存下来是整页网页，前面几万字都是样式，要紧的话排在后面。
 * 认信、读钱、读单号都从 mailBody 拿：先去掉排版，再截长度。
 */
import { stripTags } from "./stripTags.ts";

/** 正文最多存这么长 */
export const MAIL_TEXT_MAX = 100_000;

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

/** 注释里也会有给 Outlook 看的排版；没写完的不动。 */
function stripComments(html: string): string {
  let out = "";
  let pos = 0;
  for (;;) {
    const start = html.indexOf("<!--", pos);
    const end = start < 0 ? -1 : html.indexOf("-->", start + 2);
    if (end < 0) return out + html.slice(pos);
    out += html.slice(pos, start);
    pos = end + 3;
  }
}

const HREF = /\shref\s*=\s*["']?(https?:\/\/[^"'\s<>]+)/i;
/** 链接写成「文字 [网址]」，和收信时网页转文字的写法一样：认站点、认单号要看网址。 */
function linksAsText(html: string): string {
  const end = html.lastIndexOf(">") + 1;
  let url = "";
  const text = html.slice(0, end).replace(/<[^>]+>/g, (tag) => {
    if (/^<a\s/i.test(tag)) url = HREF.exec(tag)?.[1] ?? "";
    if (!url || !/^<\/a\s*>/i.test(tag)) return tag;
    const shown = ` [${url}]`;
    url = "";
    return shown;
  });
  return text + html.slice(end);
}

/** 网页转成文字：样式、脚本、注释整段去掉，换行的标签换成换行。 */
function untag(html: string, links: boolean): string {
  const bare = stripComments(stripTagBlock(stripTagBlock(html, "script"), "style"));
  return stripTags(
    (links ? linksAsText(bare) : bare)
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n\n")
      .replace(/<\/(?:div|tr|li)>/gi, "\n"),
  )
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/(?<![ \t])[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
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
  const out = untag(text, false);
  return looksLikeCssOnly(out) ? "" : out;
}

/** 真的网页才拆。「<https://…>」「<a@shop.example>」是普通文字里的写法，照原样 */
const PAGE = /<(?:!doctype|html|head|body|style|script|table|tr|td|div|p|br|span)(?=[\s/>])/i;
/** 标签去掉了、样式的字还在的：「body { … } .x { … } 正文」 */
const CSS_START = /^\s*(?:@(?:media|import|charset|font-face)\b|(?:\*|[.#][\w-]+|(?:html|body|table|td|img|div|p|a|span)\b)[^{}<>\n]{0,200}\{\s*[\w-]+\s*:)/i;
const SELECTOR = /^[\s\w.#*:,>+~@()"'=[\]%;/!-]*$/;

/** 去掉开头那一串样式，到第一句不像样式的为止。 */
function dropLeadingCss(text: string): string {
  if (!CSS_START.test(text)) return text;
  let pos = 0;
  for (;;) {
    const open = text.indexOf("{", pos);
    if (open < 0 || open - pos > 1000 || !SELECTOR.test(text.slice(pos, open))) return text.slice(pos);
    let depth = 1;
    let at = open + 1;
    for (; at < text.length && depth; at++) depth += text[at] === "{" ? 1 : text[at] === "}" ? -1 : 0;
    pos = at;
  }
}

/** 拿来认的正文：先去掉排版，再截到 max 个字。不是网页的一个字都不动。 */
export function mailBody(raw: string | null | undefined, max = Infinity): string {
  const text = String(raw ?? "");
  return (PAGE.test(text) ? untag(text, true) : dropLeadingCss(text)).slice(0, max);
}
