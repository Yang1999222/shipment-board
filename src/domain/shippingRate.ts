/**
 * v2.50.0 转运仓库的国际运费计费规则（用户自己按转运商价目表填，看板不内置任何价格）。
 *
 * 首重 + 续重：重量 ≤ 首重收首重费；超出部分按续重单位向上取整，每个单位收续重费。
 * 合箱另收一次合箱服务费。合箱试算 = 合计重量的运费 + 服务费；分开寄 = 每票各算一次运费。
 * 只是估算：实际以转运商账单为准（体积重、附加费都没算）。
 */

export type ShippingRate = {
  currency: string;
  /** 首重（kg），> 0 */
  firstKg: number;
  firstFee: number;
  /** 续重单位（kg），> 0 */
  stepKg: number;
  stepFee: number;
  /** 每次合箱的服务费（0 = 不收） */
  serviceFee: number;
};

export const RATE_FIELDS: { key: Exclude<keyof ShippingRate, "currency">; label: string; unit: "kg" | "fee" }[] = [
  { key: "firstKg", label: "首重", unit: "kg" },
  { key: "firstFee", label: "首重费用", unit: "fee" },
  { key: "stepKg", label: "续重单位", unit: "kg" },
  { key: "stepFee", label: "每个续重单位费用", unit: "fee" },
  { key: "serviceFee", label: "合箱服务费", unit: "fee" },
];

export type RateProblem = { field: string; message: string };

const MAX_KG = 1000;
const MAX_FEE = 10_000_000;

/** 校验并整理（服务端存之前、前端提交之前都用）。null / 缺省 = 不设计费规则。 */
export function readRate(raw: unknown, currencies: readonly string[]): { rate: ShippingRate | null } | RateProblem {
  if (raw == null || raw === "") return { rate: null };
  if (typeof raw !== "object" || Array.isArray(raw)) return { field: "rate", message: "计费规则格式不对" };
  const r = raw as Record<string, unknown>;
  const currency = typeof r.currency === "string" ? r.currency.toUpperCase() : "";
  if (!currencies.includes(currency)) return { field: "rate.currency", message: "不支持这个计费币种" };
  const out: Partial<ShippingRate> = { currency };
  for (const f of RATE_FIELDS) {
    const v = r[f.key];
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : f.key === "serviceFee" ? 0 : NaN;
    if (!Number.isFinite(n) || n < 0) return { field: `rate.${f.key}`, message: `请填写${f.label}（0 或正数）` };
    if (f.unit === "kg" && (n <= 0 || n > MAX_KG)) return { field: `rate.${f.key}`, message: `${f.label}要大于 0、不超过 ${MAX_KG} kg` };
    if (f.unit === "fee" && n > MAX_FEE) return { field: `rate.${f.key}`, message: `${f.label}太大了` };
    out[f.key] = Math.round(n * (f.unit === "kg" ? 1000 : 100)) / (f.unit === "kg" ? 1000 : 100);
  }
  return { rate: out as ShippingRate };
}

const EPS = 1e-9;
const money = (n: number) => Math.round(n * 100) / 100;

/** 计费重量：≤ 首重算首重；超出部分按续重单位向上取整。 */
export function chargeableKg(rate: ShippingRate, kg: number): number {
  if (!(kg > 0)) return 0;
  if (kg <= rate.firstKg + EPS) return rate.firstKg;
  const steps = Math.ceil((kg - rate.firstKg) / rate.stepKg - EPS);
  return Math.round((rate.firstKg + steps * rate.stepKg) * 1000) / 1000;
}

/** 一票（或合好的一箱）的运费；重量不是正数时 0。 */
export function shippingFee(rate: ShippingRate, kg: number): number {
  if (!(kg > 0)) return 0;
  if (kg <= rate.firstKg + EPS) return money(rate.firstFee);
  const steps = Math.ceil((kg - rate.firstKg) / rate.stepKg - EPS);
  return money(rate.firstFee + steps * rate.stepFee);
}

export type ConsolidationEstimate = {
  currency: string;
  /** 有重量的票数、合计重量、计费重量 */
  counted: number;
  weightKg: number;
  chargeKg: number;
  /** 合成一箱：运费 + 服务费 */
  freight: number;
  serviceFee: number;
  combined: number;
  /** 每票分开寄的运费合计 */
  separate: number;
  /** separate - combined；负数 = 合箱反而更贵 */
  saving: number;
  /** 没有重量、没算进去的票数 */
  missing: number;
};

export function estimateConsolidation(rate: ShippingRate, weights: readonly (number | null | undefined)[]): ConsolidationEstimate | null {
  const known = weights.filter((w): w is number => typeof w === "number" && Number.isFinite(w) && w > 0);
  if (!known.length) return null;
  const weightKg = Math.round(known.reduce((a, b) => a + b, 0) * 1000) / 1000;
  const freight = shippingFee(rate, weightKg);
  const combined = money(freight + rate.serviceFee);
  const separate = money(known.reduce((a, w) => a + shippingFee(rate, w), 0));
  return {
    currency: rate.currency,
    counted: known.length,
    weightKg,
    chargeKg: chargeableKg(rate, weightKg),
    freight,
    serviceFee: rate.serviceFee,
    combined,
    separate,
    saving: money(separate - combined),
    missing: weights.length - known.length,
  };
}

/** 「首重 0.5 kg ¥30，续重每 0.5 kg ¥12，合箱服务费 ¥10」 */
export function rateText(rate: ShippingRate, symbol: (code: string) => string): string {
  const s = symbol(rate.currency);
  const n = (v: number) => (Number.isInteger(v) ? String(v) : String(v));
  return [
    `首重 ${n(rate.firstKg)} kg ${s}${n(rate.firstFee)}`,
    `续重每 ${n(rate.stepKg)} kg ${s}${n(rate.stepFee)}`,
    rate.serviceFee > 0 ? `合箱服务费 ${s}${n(rate.serviceFee)}` : "合箱不收服务费",
  ].join("，");
}
