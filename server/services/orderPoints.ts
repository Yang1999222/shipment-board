/**
 * 订单积分（v2.17.0，Stitch「订单详情 · 日本亚马逊积分」）。
 *
 * 约定：orders.amount 一直是「实付」（已经扣掉积分），汇率折算、账单都照旧用它。
 * 这里只记旁边的几项：用了多少积分、这单能拿多少积分、到账没有、抵扣前应付多少。
 * 都是选填，留空就是没记；不会去改历史订单的金额。
 */
import { eq } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs, orders } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { withOrder } from "./orders/lock.ts";

export const POINTS_STATUSES = ["pending", "received", "revoked"] as const;
export type PointsStatus = (typeof POINTS_STATUSES)[number];
const STATUS_LABEL: Record<PointsStatus, string> = { pending: "待到账", received: "已到账", revoked: "已撤销" };

export type OrderPoints = {
  pointsUsed: number | null;
  pointsEarned: number | null;
  pointsStatus: PointsStatus | null;
  /** 纯数字字符串 */
  preDiscountAmount: string | null;
};

const MAX_POINTS = 100_000_000;

type Checked = { ok: true; value: OrderPoints } | { ok: false; field: keyof OrderPoints; message: string };

function points(v: unknown, label: string): number | null | { error: string } {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[,\s]|pt$/gi, "")) : NaN;
  if (!Number.isInteger(n) || n < 0 || n > MAX_POINTS) return { error: `${label}要是 0 到 ${MAX_POINTS.toLocaleString("en-US")} 的整数` };
  return n;
}

/** 检查一次「编辑金额与积分」提交的积分部分。 */
export function checkPoints(body: Record<string, unknown>): Checked {
  const used = points(body.pointsUsed, "使用积分");
  if (used && typeof used === "object") return { ok: false, field: "pointsUsed", message: used.error };
  const earned = points(body.pointsEarned, "本单获得积分");
  if (earned && typeof earned === "object") return { ok: false, field: "pointsEarned", message: earned.error };
  const st = body.pointsStatus;
  if (st != null && st !== "" && !POINTS_STATUSES.includes(st as PointsStatus)) {
    return { ok: false, field: "pointsStatus", message: "到账状态只能是待到账、已到账、已撤销或未记录" };
  }
  let pre: string | null = null;
  const rawPre = body.preDiscountAmount;
  if (rawPre != null && rawPre !== "") {
    const n = typeof rawPre === "number" ? rawPre : typeof rawPre === "string" ? Number(rawPre.replace(/[,\s]/g, "")) : NaN;
    if (!Number.isFinite(n) || n < 0 || n >= 1e13) return { ok: false, field: "preDiscountAmount", message: "抵扣前应付要是不小于 0 的数字" };
    pre = String(Math.round(n * 10000) / 10000);
  }
  return {
    ok: true,
    value: {
      pointsUsed: used as number | null,
      pointsEarned: earned as number | null,
      pointsStatus: st == null || st === "" ? null : (st as PointsStatus),
      preDiscountAmount: pre,
    },
  };
}

export type SetPointsResult =
  | { ok: true; points: OrderPoints }
  | { ok: false; code: "invalid_field"; field: string; message: string }
  | { ok: false; code: "not_found"; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function setOrderPoints(db: AppDb, orderId: string, body: Record<string, unknown>): Promise<SetPointsResult> {
  if (!UUID.test(orderId)) return { ok: false, code: "not_found", message: "订单不存在" };
  const checked = checkPoints(body);
  if (!checked.ok) return { ok: false, code: "invalid_field", field: checked.field, message: checked.message };
  const r = await withOrder(db, orderId, (tx) => writePoints(tx, orderId, checked.value));
  return r.ok ? r : { ok: false, code: "not_found", message: r.message };
}

async function writePoints(db: AppDb, orderId: string, v: OrderPoints): Promise<{ ok: true; points: OrderPoints }> {
  const [before] = await db
    .select({
      pointsUsed: orders.pointsUsed,
      pointsEarned: orders.pointsEarned,
      pointsStatus: orders.pointsStatus,
      preDiscountAmount: orders.preDiscountAmount,
    })
    .from(orders)
    .where(eq(orders.id, orderId));
  await db
    .update(orders)
    .set({ ...v, updatedAt: new Date() })
    .where(eq(orders.id, orderId));
  const parts = [
    v.pointsUsed != null ? `使用 ${v.pointsUsed} pt` : "",
    v.pointsEarned != null ? `获得 ${v.pointsEarned} pt${v.pointsStatus ? `（${STATUS_LABEL[v.pointsStatus]}）` : ""}` : "",
    v.preDiscountAmount != null ? `抵扣前应付 ${v.preDiscountAmount}` : "",
  ].filter(Boolean);
  await db.insert(auditLogs).values({
    actor: currentActor(),
    action: "order.points_set",
    objectType: "order",
    objectId: orderId,
    summary: parts.length ? `积分：${parts.join("，")}` : "清空了积分记录",
    diff: { before, after: v },
  });
  return { ok: true, points: v };
}
