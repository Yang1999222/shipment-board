/**
 * v2.60.0 AI 分析页的统计工具「购买与物流汇总」（只读）：最近 N 天下的单，按转运商 / 平台 / 承运商
 * 分组的单数、包裹数、金额（人民币，按下单日汇率），按周（或按月）的趋势，和停更要跟进的包裹。
 *
 * 金额：和账单一样按下单日汇率折人民币（不现查汇率：没有当天汇率的算「未计入」）；
 * 隐私设置不允许发金额时不算金额，只给单数。已取消的订单不算。
 */
import { sql } from "drizzle-orm";
import { nameLabels } from "../../../shared/domain/names.ts";
import { FUTURE_GRACE_MS, staleHours } from "../../../shared/domain/packageLight.ts";
import type { AppDb } from "../../db/client.ts";
import { GROUP_LABEL, type AnalysisData, type AnalysisGroupBy } from "../../../src/lib/aiAnalysis.ts";
import { amountToCny, loadFxIndex, orderDay } from "../fxRates.ts";
import { forwarderName, listPackageForwarding } from "../forwarding.ts";
import { trackingSinceByPackageIds } from "../orders/queries.ts";

const DAY = 86_400_000;

type Row = {
  order_id: string;
  platform: string | null;
  status: string | null;
  ordered_at: string | Date | null;
  created_at: string | Date | null;
  currency: string | null;
  amount: string | null;
  fx_rate: string | null;
  package_id: string | null;
  carrier: string | null;
  tracking_no: string | null;
  stage: string | null;
  last_at: string | Date | null;
};

const sh = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
const dayMs = (d: string) => Date.parse(`${d}T00:00:00+08:00`);

export async function purchaseSummary(
  db: AppDb,
  opts: { days?: unknown; groupBy?: unknown; allowAmount: boolean; nowMs: number },
): Promise<{ data: AnalysisData; attention: { packageId: string; quietHours: number }[] }> {
  const days = Math.min(365, Math.max(7, Math.floor(Number(opts.days) || 30)));
  const groupBy: AnalysisGroupBy = opts.groupBy === "platform" || opts.groupBy === "carrier" ? opts.groupBy : "forwarder";
  const today = sh(opts.nowMs);
  const since = sh(dayMs(today) - (days - 1) * DAY);
  // 时区边界多取一天，再按上海日期筛
  const r = (await db.execute(sql`
    SELECT o.id AS order_id, o.platform, o.status, o.ordered_at, o.created_at, o.currency, o.amount::text AS amount, o.fx_rate::text AS fx_rate,
      p.id AS package_id, p.carrier, p.tracking_no, p.stage,
      (SELECT max(e.occurred_at) FROM events e WHERE e.object_type = 'package' AND e.object_id = p.id AND e.occurred_at <= now() + ${FUTURE_GRACE_MS} * interval '1 millisecond') AS last_at
    FROM orders o
    LEFT JOIN order_packages op ON op.order_id = o.id
    LEFT JOIN packages p ON p.id = op.package_id
    WHERE COALESCE(o.ordered_at, o.created_at) >= ${new Date(dayMs(since) - DAY)}`)) as unknown as { rows?: Row[] } | Row[];
  const all = (Array.isArray(r) ? r : r.rows || []).filter((x) => !/已取消|cancel/i.test(String(x.status || "")));
  const fwd = groupBy === "forwarder" ? await listPackageForwarding(db) : null;
  const fx = opts.allowAmount ? await loadFxIndex(db) : [];
  const trackingSince = await trackingSinceByPackageIds(db, all.flatMap((x) => x.package_id ?? []));

  type Order = { id: string; day: string; label: string; cny: number | null; hasAmount: boolean; packages: string[] };
  const platformOf = nameLabels("platform", all.map((x) => x.platform));
  const carrierOf = nameLabels("carrier", all.map((x) => x.carrier));
  const orders = new Map<string, Order>();
  const attention = new Map<string, number>();
  for (const x of all) {
    const day = orderDay({ orderedAt: x.ordered_at, createdAt: x.created_at });
    if (day < since || day > today) continue;
    let o = orders.get(x.order_id);
    if (!o) {
      const label =
        groupBy === "platform"
          ? platformOf(x.platform) || "未填平台"
          : groupBy === "carrier"
            ? carrierOf(x.carrier) || "未填承运商"
            : forwarderName(x.package_id ? (fwd!.get(x.package_id)?.forwarder ?? "other") : "other");
      const cny = opts.allowAmount ? amountToCny(fx, x.amount, x.currency, day, x.fx_rate) : null;
      o = { id: x.order_id, day, label, cny: cny ? Number(cny.cny) : null, hasAmount: x.amount != null && x.amount !== "", packages: [] };
      orders.set(x.order_id, o);
    }
    if (x.package_id && !o.packages.includes(x.package_id)) o.packages.push(x.package_id);
    if (x.package_id) {
      const quiet = staleHours({ stage: x.stage, trackingNo: x.tracking_no, lastEventAt: x.last_at ? new Date(x.last_at).toISOString() : null, trackingSince: trackingSince.get(x.package_id) }, opts.nowMs);
      if (quiet != null) attention.set(x.package_id, quiet);
    }
  }

  const groups = new Map<string, { orders: number; packages: number; cny: number }>();
  let uncounted = 0;
  for (const o of orders.values()) {
    const g = groups.get(o.label) || { orders: 0, packages: 0, cny: 0 };
    g.orders++;
    g.packages += o.packages.length;
    if (o.cny !== null) g.cny += o.cny;
    else if (opts.allowAmount) uncounted++;
    groups.set(o.label, g);
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  const rows = [...groups]
    .map(([label, g]) => ({ label, orders: g.orders, packages: g.packages, cny: opts.allowAmount ? round(g.cny) : null }))
    .sort((a, b) => (b.cny ?? 0) - (a.cny ?? 0) || b.orders - a.orders || a.label.localeCompare(b.label));

  // 趋势：56 天以内按周（从最早一周起「第 1 周」），更长按月
  const unit: "week" | "month" = days <= 56 ? "week" : "month";
  const buckets: AnalysisData["trend"]["buckets"] = [];
  if (unit === "week") {
    const n = Math.ceil(days / 7);
    for (let i = 0; i < n; i++) {
      const end = sh(dayMs(today) - (n - 1 - i) * 7 * DAY);
      const startMs = Math.max(dayMs(since), dayMs(end) - 6 * DAY);
      buckets.push({ label: `第 ${i + 1} 周`, range: `${sh(startMs).slice(5)}–${end.slice(5)}`, orders: 0, cny: opts.allowAmount ? 0 : null });
    }
    for (const o of orders.values()) {
      const back = Math.floor((dayMs(today) - dayMs(o.day)) / (7 * DAY));
      const b = buckets[buckets.length - 1 - back];
      if (!b) continue;
      b.orders++;
      if (b.cny !== null && o.cny !== null) b.cny = round(b.cny + o.cny);
    }
  } else {
    const months: string[] = [];
    for (let m = since.slice(0, 7); m <= today.slice(0, 7); ) {
      months.push(m);
      const [y, mm] = m.split("-").map(Number) as [number, number];
      m = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, "0")}`;
    }
    for (const m of months) buckets.push({ label: `${Number(m.slice(5))} 月`, range: m, orders: 0, cny: opts.allowAmount ? 0 : null });
    for (const o of orders.values()) {
      const b = buckets.find((x) => x.range === o.day.slice(0, 7));
      if (!b) continue;
      b.orders++;
      if (b.cny !== null && o.cny !== null) b.cny = round(b.cny + o.cny);
    }
  }

  const total = {
    orders: orders.size,
    packages: rows.reduce((s, r) => s + r.packages, 0),
    cny: opts.allowAmount ? round(rows.reduce((s, r) => s + (r.cny ?? 0), 0)) : null,
    uncounted,
  };
  return {
    data: { days, groupBy, amounts: opts.allowAmount, rows, total, trend: { unit, buckets } },
    attention: [...attention].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([packageId, quietHours]) => ({ packageId, quietHours })),
  };
}

/** 发给模型的文字（JSON） */
export function summaryForModel(data: AnalysisData, attention: { trackingNo: string; quietHours: number; stage: string }[]) {
  return JSON.stringify({
    days: data.days,
    groupBy: GROUP_LABEL[data.groupBy],
    total: data.total,
    ...(data.amounts ? {} : { note: "隐私设置不允许发送金额，只有单数" }),
    groups: data.rows,
    trend: data.trend,
    needFollowUp: attention,
  });
}
