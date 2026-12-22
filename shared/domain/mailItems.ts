/** 从购物邮件正文里读每件商品的名字、数量、标价（亚马逊各站的格式：「* 商品名 / 数量: 1 / 1,980 JPY」）。 */
import { findTotalAmount, readMoneyLine } from "./money.ts";

export type MailLine = { name: string; quantity: number; unitPrice?: number; currency?: string };

const QTY_WORD = "(?:数量|數量|個数|Quantity|Qty|Menge|Anzahl)";
const QTY_LINE = new RegExp(`^${QTY_WORD}\\s*[:：]\\s*(\\d{1,3})(?!\\d)\\s*(.*)$`, "i");
/** 商品名被折成几行时最多接几行；再多就不是商品名了。 */
const NAME_LINES = 4;

export function readMailLines(body: string): MailLine[] {
  const lines = body.split(/\r?\n/).map((l) => l.trim());
  const out: MailLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const head = /^\*\s+(.+)$/.exec(lines[i]!);
    if (!head) continue;
    const name = [head[1]!];
    let qty: RegExpExecArray | null = null;
    let j = i + 1;
    for (; j < lines.length && name.length <= NAME_LINES; j++) {
      const l = lines[j]!;
      if (!l) continue;
      qty = QTY_LINE.exec(l);
      if (qty || /^\*\s|https?:/.test(l)) break;
      name.push(l);
    }
    const quantity = Number(qty?.[1]);
    if (!quantity) continue;
    const next = qty![2] || lines.slice(j + 1, j + 4).find(Boolean) || "";
    const price = readMoneyLine(next);
    out.push({ name: name.join(" "), quantity, ...(price ? { unitPrice: price.amount, currency: price.currency } : {}) });
    i = j;
  }
  return unitPrices(merge(out), findTotalAmount(body)?.amount ?? null);
}

/** 同名又同价的几段是同一种商品。 */
function merge(lines: MailLine[]): MailLine[] {
  const seen = new Map<string, MailLine>();
  for (const l of lines) {
    const k = `${itemKey(l.name)}|${l.unitPrice ?? ""}`;
    const had = seen.get(k);
    if (had) had.quantity += l.quantity;
    else seen.set(k, { ...l });
  }
  return [...seen.values()];
}

/** 数量后面的价格一般是单价；加起来更接近合计的那种算法才算数，免得把「3 件共多少」当成单价。 */
function unitPrices(lines: MailLine[], total: number | null): MailLine[] {
  if (total == null || !lines.some((l) => l.quantity > 1 && l.unitPrice != null)) return lines;
  const asUnit = lines.reduce((a, l) => a + (l.unitPrice ?? 0) * l.quantity, 0);
  const asLine = lines.reduce((a, l) => a + (l.unitPrice ?? 0), 0);
  if (Math.abs(total - asUnit) <= Math.abs(total - asLine)) return lines;
  return lines.map((l) => (l.unitPrice == null ? l : { ...l, unitPrice: Math.round((l.unitPrice / l.quantity) * 100) / 100 }));
}

const itemKey = (v: string) => v.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");

/** 是不是同一件商品：邮件标题里的名字常被截断，一个是另一个的开头也算。 */
export function sameItem(a: string, b: string): boolean {
  const x = itemKey(a);
  const y = itemKey(b);
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 6 && (x.startsWith(y) || y.startsWith(x)));
}

const LABELLED = new RegExp(`(?<![A-Za-z])${QTY_WORD}\\s*[:：]?\\s*(\\d{1,3})(?![\\d.,]*\\d)`, "i");
/** 「×2」「x2」要独立成词：网址里的「x7」、网页编码「&#x27;」、尺寸「30×40cm」、型号「X100」都不是数量。 */
const TIMES = /(?:^|[\s)）\]】」』\p{sc=Han}\p{sc=Hira}\p{sc=Kana}])[×✕x][ \t]?(\d{1,3})(?![\p{L}\p{N}.×✕-])/mu;

/** 整段文字里的件数；读不准就不给。 */
export function findQuantity(text: string): number | undefined {
  const n = Number(LABELLED.exec(text)?.[1] ?? TIMES.exec(text)?.[1]);
  return n >= 1 ? n : undefined;
}

/** 下单确认邮件列的是整单；发货邮件可能只列这个包裹里的几件。 */
export function isOrderConfirmation(subject: string | null | undefined): boolean {
  return /已订购|订单确认|确认订单|ご注文の確認|注文確認|注文済み|\bOrdered\b|order confirm|order of|Bestellbestätigung|Bestellt\b|Ihre Bestellung/i.test(subject ?? "");
}
