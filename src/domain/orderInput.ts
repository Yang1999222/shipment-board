/**
 * Loose order fields typed or pasted by a person (v2.4.0), shared by the add
 * form and the server so a bad value is a clear message, never a crash:
 * before this, "2026-12-10～12-12" as 下单时间 reached `new Date()` on the
 * server and the save failed with "Invalid time value".
 */
import type { NewParcel } from "../../shared/domain/parcels.ts";
import { normalizeCurrency } from "../fx/currencyCode.ts";

const FULLWIDTH = /[０-９．，：／－]/g;

function halfWidth(s: string) {
  return s.replace(FULLWIDTH, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

function realDay(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  if (y < 1990 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const DAY_RE = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})日?/;

/**
 * The first calendar day in the text, as YYYY-MM-DD: 2026-12-05,
 * 2026/12/5, 2026.12.5, 2026年12月5日, "2026-12-10～12-12" (→ 12-10), with
 * any time or weekday after it. null when there is none or it is not real.
 */
export function parseLooseDay(raw: string | null | undefined): string | null {
  const s = halfWidth(String(raw ?? "").trim());
  if (!s) return null;
  const m = DAY_RE.exec(s);
  if (!m) return null;
  return realDay(Number(m[1]), Number(m[2]), Number(m[3]));
}

/**
 * 下单时间 as an ISO instant. A full ISO date-time is kept as it is; a bare
 * day (any form parseLooseDay reads) is midnight in Shanghai, or that day's
 * "HH:MM" when a time follows it. null when no day can be read.
 */
export function parseOrderedAt(raw: string | null | undefined): string | null {
  const s = halfWidth(String(raw ?? "").trim());
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
    const t = Date.parse(s);
    if (Number.isFinite(t)) return new Date(t).toISOString();
  }
  const day = parseLooseDay(s);
  if (!day) return null;
  const m = DAY_RE.exec(s)!;
  const time = /(?:^|[^\d])(\d{1,2}):(\d{2})/.exec(s.slice(m.index + m[0].length));
  const hh = time ? Number(time[1]) : 0;
  const mm = time ? Number(time[2]) : 0;
  if (hh > 23 || mm > 59) return `${day}T00:00:00+08:00`;
  return new Date(`${day}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+08:00`).toISOString();
}

/** Symbols / words before or after a number → ISO code. ¥ alone is CNY or JPY, so it says nothing. */
const AMOUNT_MARKS: [RegExp, string][] = [
  [/HK\$|港币|港元/i, "HKD"],
  [/NT\$|新台币|台币/i, "TWD"],
  [/A\$|AU\$|澳元/i, "AUD"],
  [/C\$|CA\$|加元/i, "CAD"],
  [/S\$|SG\$|新加坡元|新币/i, "SGD"],
  [/US\$|美元|美金/i, "USD"],
  [/CN¥|人民币|RMB/i, "CNY"],
  [/JP¥|日元|日币|円/i, "JPY"],
  [/€|欧元/i, "EUR"],
  [/£|英镑/i, "GBP"],
  [/₩|韩元/i, "KRW"],
  [/\$/, "USD"],
  [/元/, "CNY"],
];

export type ParsedAmount = {
  /** Plain decimal text, e.g. "1299.5". */
  amount: string;
  /** Read from the text (symbol, word or ISO code), when there was one. */
  currency: string | null;
};

/**
 * 金额 typed as a person writes it: "1,299", "¥ 3,980", "$12.50", "12.5 USD",
 * "3980円", "１２３４". null when there is no number, or two different ones.
 */
export function parseAmountText(raw: string | number | null | undefined): ParsedAmount | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? { amount: trimDecimal(String(raw)), currency: null } : null;
  }
  const s = halfWidth(String(raw ?? "").trim());
  if (!s || /^[-−]|[-−]\s*(?:[$¥￥€£₩]\s*)?\d/.test(s)) return null; // negative
  const nums = s.match(/\d[\d,\s]*(?:\.\d+)?|\.\d+/g);
  if (!nums || nums.length !== 1) return null;
  const digits = nums[0]!.trim();
  // A comma only separates thousands: "9,99" (a decimal comma) is refused, not read as 999.
  if (digits.includes(",") && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(digits.replace(/\s/g, ""))) return null;
  const n = digits.replace(/[,\s]/g, "");
  if (!/^\d*\.?\d+$/.test(n) || !Number.isFinite(Number(n))) return null;
  const rest = s.replace(nums[0]!, " ").trim();
  let currency: string | null = null;
  const code = /\b([A-Za-z]{3})\b/.exec(rest);
  if (code && normalizeCurrency(code[1]) && code[1]!.toUpperCase() !== "RMB") currency = code[1]!.toUpperCase();
  if (!currency) {
    for (const [re, c] of AMOUNT_MARKS) {
      if (re.test(rest)) {
        currency = c;
        break;
      }
    }
  }
  return { amount: trimDecimal(n), currency };
}

function trimDecimal(n: string) {
  if (!n.includes(".")) return n.replace(/^0+(?=\d)/, "");
  return n.replace(/^0+(?=\d)/, "").replace(/(?:\.|(?<![0.]))0+$/, "") || "0";
}

/** The currencies offered next to 金额, most used first. */
export const AMOUNT_CURRENCIES: { code: string; name: string }[] = [
  { code: "CNY", name: "人民币" },
  { code: "JPY", name: "日元" },
  { code: "USD", name: "美元" },
  { code: "EUR", name: "欧元" },
  { code: "GBP", name: "英镑" },
  { code: "KRW", name: "韩元" },
  { code: "HKD", name: "港币" },
  { code: "TWD", name: "新台币" },
  { code: "AUD", name: "澳元" },
  { code: "CAD", name: "加元" },
  { code: "SGD", name: "新加坡元" },
  { code: "CHF", name: "瑞士法郎" },
  { code: "THB", name: "泰铢" },
  { code: "MYR", name: "马来西亚林吉特" },
];

export type OrderFieldCheck =
  | {
      ok: true;
      orderedAt?: string | null;
      expectedDeliveryDate?: string | null;
      amount?: string | null;
      currency?: string | null;
    }
  | { ok: false; field: string; message: string };

const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const blank = (v: unknown) => v === null || v === undefined || (typeof v === "string" && !v.trim());

/**
 * Check and normalise the four loose fields of an order body. Only keys
 * present in the body are returned (null = clear it). A currency read from
 * the amount text fills an empty currency; it never overrides one given.
 */
export function checkOrderFields(body: Record<string, unknown>): OrderFieldCheck {
  const out: Extract<OrderFieldCheck, { ok: true }> = { ok: true };
  if (has(body, "orderedAt")) {
    const v = body.orderedAt;
    if (blank(v)) out.orderedAt = null;
    else {
      const iso = typeof v === "string" ? parseOrderedAt(v) : null;
      if (!iso) return { ok: false, field: "orderedAt", message: `下单时间「${String(v)}」看不懂，请写成 2026-12-05` };
      out.orderedAt = iso;
    }
  }
  if (has(body, "expectedDeliveryDate")) {
    const v = body.expectedDeliveryDate;
    if (blank(v)) out.expectedDeliveryDate = null;
    else {
      const day = typeof v === "string" ? parseLooseDay(v) : null;
      if (!day) {
        return { ok: false, field: "expectedDeliveryDate", message: `预计送达「${String(v)}」看不懂，请写成 2026-12-10` };
      }
      out.expectedDeliveryDate = day;
    }
  }
  let fromAmount: string | null = null;
  if (has(body, "amount")) {
    const v = body.amount;
    if (blank(v)) out.amount = null;
    else {
      const p = typeof v === "string" || typeof v === "number" ? parseAmountText(v) : null;
      if (!p) return { ok: false, field: "amount", message: `金额「${String(v)}」不是一个数字，请只写数字，如 1299.5` };
      out.amount = p.amount;
      fromAmount = p.currency;
    }
  }
  if (has(body, "currency")) {
    const v = body.currency;
    if (blank(v)) out.currency = fromAmount;
    else {
      const c = typeof v === "string" ? normalizeCurrency(v) : null;
      if (!c) return { ok: false, field: "currency", message: `币种「${String(v)}」认不出，请选 CNY / JPY / USD 这类代码` };
      out.currency = c;
    }
  } else if (fromAmount) {
    out.currency = fromAmount;
  }
  return out;
}

/** What 录入 confirms (moved from AddOrderPanel.tsx in v2.7.0 so the server can import ordersApi types). */
export type ConfirmedOrderInput = {
  trackingNo?: string;
  itemNote: string;
  /** User note (备注), stored apart from the item name. */
  remark?: string;
  carrier?: string;
  platform?: string;
  orderNo?: string;
  orderedAt?: string;
  /** v2.48.0 手动填写的数量（默认 1） */
  quantity?: number;
  currency?: string;
  amount?: string;
  eta?: string;
  status?: string;
  sourcePasteId?: string;
  allowDuplicateTracking?: boolean;
  /** v3.11.0 两个包裹以上：商品、单号、承运商都写在各自的包裹里，不看上面那几项 */
  parcels?: NewParcel[];
};
