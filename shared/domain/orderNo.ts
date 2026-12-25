/**
 * v3.7 订单号认法：手动录的常带「订单编号」「Order #」和从网页复制来的看不见字符，
 * 和邮件里的同一个号对不上，就会多建一单。比较、存新单之前都先过这里。
 */
const LABEL = /^(?:(?:amazon|亚马逊|亞馬遜|アマゾン)\s*)?(?:订单编号|订单号码?|訂單編號|訂單號碼?|注文番号|ご注文番号|order\s*(?:no\.?|number|id|#)?|bestell(?:nummer|nr\.?|ung)?|转运单编号|轉運單編號)\s*[:：#＃.]*\s*/i;
const AMAZON = /(?<![\d-])(\d{3})\s*[-–—‐‑]\s*(\d{7})\s*[-–—‐‑]\s*(\d{7})(?![\d]|\s*[-–—‐‑]\s*\d)/;
const ALONE = /^(\d{3})\s?-\s?(\d{7})\s?-\s?(\d{7})\s*(?:[<([]?https?:\S*)?$/;

/** 去掉前缀和看不见的字符。亚马逊的号统一成 3-7-7；认不出的只去掉空白和不可见字符，别的不动。 */
export function cleanOrderNo(raw: string | null | undefined): string {
  const s = String(raw ?? "").normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  const amazon = s.match(AMAZON);
  if (amazon) return `${amazon[1]}-${amazon[2]}-${amazon[3]}`;
  const bare = s.replace(LABEL, "").trim();
  return bare && /\d/.test(bare) ? bare : s;
}

/** 末尾的「-1」「-2」是一个订单分几个包裹、人自己加的：去掉它。没有这种后缀的返回空。 */
export function wholeOrderNo(raw: string | null | undefined): string {
  return /^(.*\d)\s*[-–—‐‑]\s*\d{1,2}$/.exec(cleanOrderNo(raw))?.[1] ?? "";
}

/**
 * 信里列出来的亚马逊订单号（统一写法，去重）：前面写着「订单编号」「Order #」，自己成一行，
 * 或者写在下一行。句子里顺带提到的别的单不算。
 */
export function listedOrderNos(text: string): string[] {
  const out = new Set<string>();
  let labelled = false;
  for (const raw of text.normalize("NFKC").replace(/\p{Cf}/gu, "").split("\n")) {
    const line = raw.trim().slice(0, 200);
    if (!line) continue;
    const label = LABEL.exec(line)?.[0] ?? "";
    // 号码后面常跟着它自己的链接
    const m = label || labelled ? ALONE.exec(line.slice(label.length)) : null;
    if (m) out.add(`${m[1]}-${m[2]}-${m[3]}`);
    labelled = Boolean(label) && label.length === line.length;
  }
  return [...out];
}

/** 比较用：大小写、空格、横线写法不同也算同一个。太短的（容易撞）返回空，不参与比较。 */
export function orderNoKey(raw: string | null | undefined): string {
  const k = cleanOrderNo(raw).replace(/[\s\-–—‐‑_.]/g, "").toUpperCase();
  return k.length >= 6 && /\d/.test(k) ? k : "";
}
