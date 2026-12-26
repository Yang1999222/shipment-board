/** v3.9 一封信怎么打开：去哪家邮箱、是直接到那一封还是要自己搜；正文里的网址只留真实域名。 */
import type { MailRef } from "../contracts/mailRef.ts";
import { webmailOf } from "../mailProviders.ts";
import { mailProvider } from "./mailSources.ts";

/** /api/mail/refs 一次最多查几个；多了页面自己分几次 */
export const MAIL_REFS_MAX = 100;

/** direct = 网址直接到那一封（或搜好的结果）；不是的先复制标题，到邮箱里自己搜 */
export type BoxLink = { id: string; name: string; url: string; direct: boolean };

const GMAIL_SEARCH = "https://mail.google.com/mail/u/0/#search/";

export function boxLinks(mail: Pick<MailRef, "boxes" | "messageId" | "subject">): BoxLink[] {
  return mail.boxes.flatMap((id) => {
    const p = mailProvider(id);
    const home = webmailOf(p);
    if (!p || !home) return [];
    // 只有 Gmail 能用网址找信；QQ 等要带登录凭证才行，不能用
    const find = id !== "gmail" ? "" : mail.messageId ? `rfc822msgid:${encodeURIComponent(mail.messageId)}` : encodeURIComponent(mail.subject.trim());
    return [{ id, name: p.name.replace(/（.*）$/, ""), url: find ? GMAIL_SEARCH + find : home, direct: Boolean(find) }];
  });
}

/** 发件人拆成地址和自己写的名字。名字能随便写，认真假要看地址。 */
export function senderParts(sender: string | null | undefined): { address: string; name: string } | null {
  const text = (sender ?? "").trim();
  if (!text) return null;
  const open = text.lastIndexOf("<");
  const close = text.indexOf(">", open);
  if (open < 0 || close < 0) return { address: text, name: "" };
  return { address: text.slice(open + 1, close).trim(), name: text.slice(0, open).trim().replace(/^"|"$/g, "") };
}

/** 网址真正通向的域名；`https://shop.example@evil.example/` 是 evil.example，长得像的外文字母会变成 xn-- 开头。 */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname || "看不出的网址";
  } catch {
    return "看不出的网址";
  }
}

// 域名里可以有外文字母（冒充的常这样写），后面的路径只认 ASCII：紧跟着的中文、日文是正文
const URL_TEXT = "https?:\\/\\/[^\\s/<>\"'\\[\\]（）【】「」，。、]+(?:\\/(?:(?![()<>\"'\\[\\]])[\\x21-\\x7e])*)?";
/** 没写 http 的网址：「www.shop.example」「shop.example/upload」。文件名、邮箱地址不算 */
const SITE_TEXT = "(?<![\\w@.-])(?:[\\w-]{1,63}\\.){1,5}(?!(?:pdf|jpe?g|png|gif|heic|zip|rar|docx?|xlsx?|txt|csv)\\b)[a-z]{2,20}(?![\\w@-])(?:\\/[^\\s[\\]]{0,300})?";
/** 「文字 [网址]」是 HTML 邮件转成文字时链接的写法：文字可能写着别家的网址，真去的是方括号里的。 */
const LINK = new RegExp(`\\[(${URL_TEXT})\\]|(${URL_TEXT})(?:[ \\n]?\\[(${URL_TEXT})\\])?|(${SITE_TEXT})[ \\n]?\\[(${URL_TEXT})\\]`, "gi");

/** 写的是 shop.example，去的是它自己或它下面的 www.shop.example，算一样；反过来不算 */
const sameSite = (goes: string, said: string) => {
  const site = said.replace(/^www\./, "");
  return goes === site || goes.endsWith(`.${site}`);
};

const PICTURE = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;
/** 方括号里的网址是链接、是图片，还是分不清（图片转成文字也写成方括号）。known = 这封信真链接的域名（link_hosts），没记过是空的。 */
function kindOf(url: string, known: ReadonlySet<string>, glued: boolean): "link" | "picture" | "unsure" {
  // 和收信时记域名的写法一致（mailIngest/linkHosts.ts）；外文字母的它记不下来，当成链接
  const host = /^https?:\/\/([a-z0-9.-]+)/i.exec(url)?.[1]?.toLowerCase();
  const picture = PICTURE.test(url.replace(/[?#].*$/, ""));
  if (known.size && (!host || known.has(host))) return picture ? "unsure" : "link";
  // 转成文字时，链接和前面的字隔着空格，图片是贴着的
  return picture || (known.size && glued) ? "picture" : "unsure";
}

/**
 * 正文里的网址换成它真正通向的网站：长长一串看不出真假，也不给点。文字写着一家、通向另一家的，两个都写出来，标「不一样」。
 * 图片的地址去掉；分不清是图片还是链接的只写通向哪里，不标。
 */
export function plainLinks(text: string, linkHosts: string | null | undefined = ""): string {
  const known = new Set((linkHosts ?? "").toLowerCase().split(/\s+/).filter(Boolean));
  return text.replace(LINK, (all: string, boxed: string | undefined, full: string | undefined, fullTo: string | undefined, site: string | undefined, siteTo: string | undefined, at: number) => {
    const to = boxed ?? fullTo ?? siteTo;
    const own = site ?? (full ? `（链接：${hostOf(full)}）` : "");
    if (!to) return own;
    const open = at + all.lastIndexOf("[");
    const kind = kindOf(to, known, open > 0 && /\S/.test(text[open - 1]!));
    if (kind === "picture") return own;
    const goes = hostOf(to);
    const said = full ? hostOf(full) : site ? hostOf(`http://${site}`) : goes;
    const same = sameSite(goes, said);
    // 分不清的：前面的网址和它各写各的
    if (kind === "unsure" && full && !same) return `${own}（链接：${goes}）`;
    return `${site ? `${site} ` : ""}（链接：${goes}${same || kind === "unsure" ? "" : `，和文字写的 ${said} 不一样`}）`;
  });
}

/** 有没有标「不一样」的 */
export const hasMismatch = (text: string): boolean => /（链接：[^（）]*，和文字写的 [^（）]* 不一样）/.test(text);
/** 有这种标记时写在原信下面：正规公司也常这样发 */
export const MISMATCH_NOTE = "标了「不一样」不一定是假的，有的公司发信会用中转网址。拿不准就自己打开官网进去。";
