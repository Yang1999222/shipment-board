import { boardFetch } from "./boardFetch.ts";
import { dayZh, daysRange } from "./etaApi.ts";

/** v2.21.0 送达估算。和 server/services/estimator.ts 对应。 */
export type Filter = "origin" | "carrier" | "domesticCarrier";
export type Confidence = "good" | "fair" | "rough";
export type RangeStats = { n: number; p25: number; p50: number; p75: number };

export type EstimateResult = {
  ok: true;
  input: { origin: string | null; carrier: string | null; domesticCarrier: string | null; shipDate: string };
  basis: { used: Filter[]; dropped: Filter[]; windowDays: number | null; n: number };
  total: RangeStats | null;
  from: string | null;
  likely: string | null;
  to: string | null;
  confidence: Confidence | null;
  histogram: { days: number; count: number }[];
  segments: { key: string; label: string; n: number; stats: RangeStats | null }[];
};

export type EstimatorOptions = {
  origins: { value: string; n: number }[];
  carriers: { value: string; n: number }[];
  domesticCarriers: { value: string; n: number }[];
  samples: number;
  recentSamples: number;
};

export type EstimatorDefaults = {
  packageId: string;
  orderId: string | null;
  rowVersion: number | null;
  label: string;
  origin: string | null;
  carrier: string | null;
  domesticCarrier: string | null;
  shipDate: string;
  delivered: boolean;
};

export type EstimateForm = { origin: string; carrier: string; domesticCarrier: string; shipDate: string };

async function json<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.message || `服务端返回 ${res.status}`);
  return data;
}

export const estimatorKeys = {
  options: ["estimator", "options"] as const,
  defaults: (packageId: string) => ["estimator", "defaults", packageId] as const,
  estimate: (f: EstimateForm) => ["estimator", "estimate", f.origin, f.carrier, f.domesticCarrier, f.shipDate] as const,
};

export async function fetchEstimatorOptions(): Promise<EstimatorOptions> {
  return json(await boardFetch("/api/estimator/options", { cache: "no-store" }));
}

export async function fetchEstimatorDefaults(packageId: string): Promise<EstimatorDefaults> {
  return json(await boardFetch(`/api/estimator/packages/${encodeURIComponent(packageId)}`, { cache: "no-store" }));
}

export async function fetchEstimate(form: EstimateForm): Promise<EstimateResult> {
  return json(
    await boardFetch("/api/estimator", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        origin: form.origin || null,
        carrier: form.carrier || null,
        domesticCarrier: form.domesticCarrier || null,
        shipDate: form.shipDate || null,
      }),
    }),
  );
}

export const CONFIDENCE_LABEL: Record<Confidence, string> = { good: "较准", fair: "一般", rough: "仅供参考" };

const FILTER_LABEL: Record<Filter, string> = { origin: "起运仓", carrier: "国际段承运商", domesticCarrier: "国内段承运商" };

/** 「12 月 21 日 – 12 月 24 日」 */
export function resultRange(r: EstimateResult, nowYear?: number): string {
  if (!r.from || !r.to) return "";
  return r.from === r.to ? dayZh(r.from, nowYear) : `${dayZh(r.from, nowYear)} – ${dayZh(r.to, nowYear)}`;
}

/** 「基于近 90 天 42 票同线路记录」以及放宽了什么。 */
export function basisLines(r: EstimateResult): string[] {
  const b = r.basis;
  if (!r.total) return ["已签收的记录不够 5 票，还估不出来。多签收几票后再来看。"];
  const when = b.windowDays ? `近 ${b.windowDays} 天` : "全部";
  const what = b.used.length ? "同线路" : "全部已签收的";
  const lines = [`基于${when} ${b.n} 票${what}记录`];
  if (b.dropped.length) lines.push(`同样${b.dropped.map((k) => FILTER_LABEL[k]).join("、")}的记录不够 5 票，这一项没算进去`);
  if (!b.windowDays && b.used.length) lines.push("近 90 天不够，用了更早的记录");
  return lines;
}

export const segmentRange = (s: RangeStats | null) => (s ? daysRange(s) : "—");

/** 分布图的柱子：落在估算区间内的标出来，最可能那天单独标。 */
export function histogramBars(r: EstimateResult) {
  if (!r.histogram.length) return [];
  const lo = r.histogram[0]!.days;
  const hi = r.histogram[r.histogram.length - 1]!.days;
  const byDay = new Map(r.histogram.map((h) => [h.days, h.count]));
  const bars: { days: number; count: number; inRange: boolean; likely: boolean }[] = [];
  for (let d = lo; d <= hi; d++) {
    bars.push({
      days: d,
      count: byDay.get(d) || 0,
      inRange: Boolean(r.total && d >= r.total.p25 && d <= r.total.p75),
      likely: r.total?.p50 === d,
    });
  }
  return bars;
}

const PREFS = "wuliu-estimator-v1";

export function readEstimatorForm(today: string): EstimateForm {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS) || "{}") as Partial<EstimateForm>;
    return { origin: raw.origin || "", carrier: raw.carrier || "", domesticCarrier: raw.domesticCarrier || "", shipDate: today };
  } catch {
    return { origin: "", carrier: "", domesticCarrier: "", shipDate: today };
  }
}

export function writeEstimatorForm(f: EstimateForm) {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ origin: f.origin, carrier: f.carrier, domesticCarrier: f.domesticCarrier }));
  } catch {
    /* private mode */
  }
}
