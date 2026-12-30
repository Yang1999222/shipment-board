/**
 * 包裹的「最后轨迹」只认现在这个单号的（docs/REQUIREMENTS_ARCHITECTURE_v3.md §2.2.1）。
 * 清单、详情、库存、地图、AI 都从这里取，算法只写这一遍。
 *
 * - 现在的单号 = 最后一段。它的轨迹挂在这一段上（没记段的算第一段的），收到时间不早于这一段的 created_at：
 *   单号填错改对时 created_at 改成改的那一刻，之前收到的是错单号的。
 * - 查到过它的轨迹：最后轨迹、停更都照它，上一个单号的再晚也不算。
 * - 还没查到：先用之前的，另给出换单号的时间，停更从那时算起。
 */
import { sql, type SQL } from "drizzle-orm";
import { FUTURE_GRACE_MS } from "../../shared/domain/packageLight.ts";
import type { AppDb } from "../db/client.ts";

/** 到了自提点自动算签收的，时间线里记的那一条（pickupSigned.ts） */
export const PICKUP_EVENT = "pickup_signed";
/** 能撤销的签收：人点的、到了自提点自动算的 */
export const UNDOABLE = ["user_complete", PICKUP_EVENT];

/** 查件、推送、手动加的轨迹；看板自己记的（改阶段、签收、关联单号）不算 */
const TRACK = sql`(e.event_type IS NULL OR e.event_type LIKE 'track%')`;
/** 撤销了的「已签收」、撤销那一条：当没点过。算进去的话，点错一下又撤销，「停更」的提醒就没了 */
const UNDONE = sql`(e.event_type = 'user_complete_undo' OR (e.event_type = 'user_complete' AND p.stage <> 'delivered'))`;
const OWN = sql`((e.package_leg_id = leg.id OR (leg.seq = 1 AND e.package_leg_id IS NULL)) AND e.received_at >= leg.created_at)`;
/** 比现在晚 1 小时以上的（承运商时区写错了、预告）不算最新：不然一直压着停更 */
const past = (nowMs: number) => sql`e.occurred_at <= ${new Date(nowMs + FUTURE_GRACE_MS)}`;
const lastLeg = (packageId: SQL) =>
  sql`package_legs leg ON leg.package_id = ${packageId} AND NOT EXISTS (SELECT 1 FROM package_legs n WHERE n.package_id = leg.package_id AND n.seq > leg.seq)`;

/** 收到得比这一段还早：错单号的 */
const EARLY = sql`(e.package_leg_id = leg.id AND e.received_at < leg.created_at)`;
/** 只剩第一段，轨迹挂的那一段已经删掉了：不是这个包裹的单号。段还在、是别的包裹的（合并后又恢复），照算 */
const DROPPED = sql`(leg.seq = 1 AND e.package_leg_id <> leg.id AND NOT EXISTS (SELECT 1 FROM package_legs x WHERE x.id = e.package_leg_id))`;

/**
 * 接在 `FROM packages p` 后面，每个包裹多一行 tt：
 * last_at 最后轨迹；since 换上现在这个单号的时间（没换过、或者已经查到它的轨迹，是空的）。
 * 5000 个包裹 5 万条轨迹约 0.07 秒；再加列（比如最早的轨迹）会慢一半，要用的地方自己查。
 */
export const trackTimes = (nowMs = Date.now()) => sql`
  LEFT JOIN ${lastLeg(sql`p.id`)}
  LEFT JOIN LATERAL (
    SELECT
      CASE WHEN bool_or(${OWN} AND ${TRACK}) THEN max(e.occurred_at) FILTER (WHERE ${OWN}) ELSE max(e.occurred_at) FILTER (WHERE ${DROPPED} IS NOT TRUE) END AS last_at,
      CASE WHEN bool_or(${OWN} AND ${TRACK}) THEN NULL WHEN leg.seq > 1 OR bool_or(${EARLY} AND ${TRACK}) THEN leg.created_at END AS since
    FROM events e WHERE e.object_type = 'package' AND e.object_id = p.id AND ${past(nowMs)} AND ${UNDONE} IS NOT TRUE
  ) tt ON true`;

/** 最后轨迹那一条的某一列；和 trackTimes 一起用。同一时刻有几条的，先取现在这个单号的。 */
export const lastTrack = (column: "id" | "summary") => sql`(
  SELECT ${sql.raw(`e.${column}`)} FROM events e
  WHERE e.object_type = 'package' AND e.object_id = p.id AND e.occurred_at = tt.last_at AND ${UNDONE} IS NOT TRUE
  ORDER BY ${OWN} DESC NULLS LAST, e.received_at DESC LIMIT 1)`;

export type TrackTimes = { lastEventAt: string | null; trackingSince: string | null; /** 最后轨迹是哪一条（事件 id），withId 才有 */ lastEventId?: string | null };

type Raw = Record<string, string | Date | null>;
const rowsOf = async (db: AppDb, q: SQL) => ((await db.execute(q)) as unknown as { rows: Raw[] }).rows;
/** 直接写的 SQL，时间可能是 Date，也可能是数据库的文字 */
export const isoOf = (at: string | Date | null | undefined) => (at ? new Date(at).toISOString() : null);

const WIDE_IN_LIST = 500;

export async function trackTimesByPackageIds(db: AppDb, packageIds: string[], opts?: { withId?: boolean }): Promise<Map<string, TrackTimes>> {
  const ids = [...new Set(packageIds.filter(Boolean))];
  if (!ids.length) return new Map();
  // 整张清单几千个 id，写进 IN 里发过去、解析比全查一遍还慢：全查，这里再挑
  const some = ids.length <= WIDE_IN_LIST ? sql`WHERE p.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``;
  const wanted = new Set(ids);
  const rows = await rowsOf(db, sql`SELECT p.id, tt.*${opts?.withId ? sql`, ${lastTrack("id")} AS last_id` : sql``} FROM packages p ${trackTimes()} ${some}`);
  return new Map(
    rows
      .filter((r) => wanted.has(String(r.id)))
      .map((r) => [String(r.id), { lastEventAt: isoOf(r.last_at), trackingSince: isoOf(r.since), ...(opts?.withId ? { lastEventId: r.last_id ? String(r.last_id) : null } : {}) }]),
  );
}

/** 现在这个单号自己最新的一条轨迹；还没查到是 null。 */
export async function newestOwnTrack(db: AppDb, packageId: string) {
  const [r] = await rowsOf(
    db,
    sql`SELECT e.id, e.summary, e.occurred_at FROM events e JOIN ${lastLeg(sql`e.object_id`)}
        WHERE e.object_type = 'package' AND e.object_id = ${packageId} AND ${TRACK} AND ${OWN} AND ${past(Date.now())}
        ORDER BY e.occurred_at DESC, e.received_at DESC LIMIT 1`,
  );
  return r ? { id: String(r.id), summary: String(r.summary), occurredAt: new Date(r.occurred_at!) } : null;
}

/** 现在这个单号最近的几条轨迹，新的在前；saved 是什么时候收到的。 */
export async function recentOwnLines(db: AppDb, packageId: string, limit = 20) {
  const rows = await rowsOf(
    db,
    sql`SELECT e.summary, e.occurred_at, e.received_at FROM events e JOIN ${lastLeg(sql`e.object_id`)}
        WHERE e.object_type = 'package' AND e.object_id = ${packageId} AND ${TRACK} AND ${OWN} AND ${past(Date.now())}
        ORDER BY e.occurred_at DESC, e.received_at DESC LIMIT ${limit}`,
  );
  return rows.map((r) => ({ text: String(r.summary), at: new Date(r.occurred_at!), saved: new Date(r.received_at!).getTime() }));
}

export type OwnTrack = { packageId: string; orderId: string; stage: string; carrier: string | null; trackingNo: string | null; /** 早的在前 */ track: { at: number; text: string }[] };

/** 这些包裹现在这个单号的全部轨迹，没有轨迹的也列。签收了的，手动点「已到手」那一条也算。where 里包裹叫 p。 */
export async function ownTracks(db: AppDb, where: SQL): Promise<OwnTrack[]> {
  const rows = await rowsOf(
    db,
    sql`SELECT p.id, p.stage, p.carrier, p.tracking_no, e.summary, e.occurred_at,
          (SELECT op.order_id FROM order_packages op WHERE op.package_id = p.id ORDER BY op.created_at, op.order_id LIMIT 1) AS order_id
        FROM packages p LEFT JOIN ${lastLeg(sql`p.id`)}
        LEFT JOIN events e ON e.object_type = 'package' AND e.object_id = p.id AND ${past(Date.now())}
          AND ((${TRACK} AND ${OWN}) OR (e.event_type = 'user_complete' AND p.stage = 'delivered'))
        WHERE ${where} ORDER BY p.id, e.occurred_at, e.received_at`,
  );
  const out = new Map<string, OwnTrack>();
  for (const r of rows) {
    if (!r.order_id) continue;
    const id = String(r.id);
    const hit = out.get(id) ?? { packageId: id, orderId: String(r.order_id), stage: String(r.stage), carrier: r.carrier as string | null, trackingNo: r.tracking_no as string | null, track: [] };
    if (r.occurred_at) hit.track.push({ at: new Date(r.occurred_at).getTime(), text: String(r.summary) });
    out.set(id, hit);
  }
  return [...out.values()];
}

/** 找「这个包裹哪天到的」要看的（stock/arrivals.ts）；早的在前 */
export type ArrivalEvents = {
  /** 现在这个单号的轨迹里，像是写着签收的 */
  track: { at: number; text: string }[];
  /** 人标已签收（done）、撤销、改成别的阶段；到了自提点自动算签收的也在里面。saved 是什么时候点的 */
  hand: { at: number; saved: number; done: boolean }[];
  /** 现在这个单号查到了轨迹时：只有别的单号写过的那些时刻 */
  foreign: Set<number>;
  /** 用上现在这个单号的时间 */
  numberedAt: number;
  /** 包裹最后一次变动 */
  touched: Date;
};

export async function arrivalEvents(db: AppDb, packageIds: readonly string[]): Promise<Map<string, ArrivalEvents>> {
  const out = new Map<string, ArrivalEvents>();
  if (!packageIds.length) return out;
  const wanted = new Set(packageIds);
  const some = packageIds.length <= WIDE_IN_LIST ? sql`WHERE p.id IN (${sql.join([...wanted].map((id) => sql`${id}::uuid`), sql`, `)})` : sql``;
  const seen = sql`JOIN events e ON e.object_type = 'package' AND e.object_id = p.id AND ${past(Date.now())}`;
  const [pkgs, said, other] = await Promise.all([
    rowsOf(db, sql`SELECT p.id, p.updated_at, leg.created_at AS numbered_at FROM packages p LEFT JOIN ${lastLeg(sql`p.id`)} ${some}`),
    rowsOf(db, sql`SELECT p.id, e.event_type, e.summary, e.occurred_at, e.received_at FROM packages p LEFT JOIN ${lastLeg(sql`p.id`)}
      ${seen} AND ((${TRACK} AND ${OWN} AND e.summary ~* '签收|妥投|派送成功|deliver') OR e.event_type IN ('user_complete', 'user_complete_undo', 'user_stage_correct') OR (e.event_type = ${PICKUP_EVENT} AND ${OWN}))
      ${some} ORDER BY p.id, e.occurred_at, e.received_at`),
    rowsOf(db, sql`SELECT * FROM (SELECT p.id, e.occurred_at, bool_or(${OWN}) AS own, bool_or(bool_or(${OWN} AND ${TRACK})) OVER (PARTITION BY p.id) AS checked FROM packages p JOIN ${lastLeg(sql`p.id`)} ${seen} ${some} GROUP BY p.id, e.occurred_at) x
      WHERE x.checked AND x.own IS NOT TRUE`),
  ]);
  for (const r of pkgs) if (wanted.has(String(r.id))) out.set(String(r.id), { track: [], hand: [], foreign: new Set(), numberedAt: r.numbered_at ? new Date(r.numbered_at).getTime() : 0, touched: new Date(r.updated_at!) });
  for (const r of said) {
    const at = new Date(r.occurred_at!).getTime();
    const type = String(r.event_type ?? "");
    const p = out.get(String(r.id));
    if (type.startsWith("user_") || type === PICKUP_EVENT) p?.hand.push({ at, saved: new Date(r.received_at!).getTime(), done: UNDOABLE.includes(type) || (type === "user_stage_correct" && /→ 已签收（/.test(String(r.summary))) });
    else p?.track.push({ at, text: String(r.summary) });
  }
  for (const r of other) out.get(String(r.id))?.foreign.add(new Date(r.occurred_at!).getTime());
  for (const p of out.values()) p.hand.sort((a, b) => a.saved - b.saved);
  return out;
}

/**
 * 这几个包裹最晚什么时候就已经发出了：商家发的那一段、现在这个单号最早的一条轨迹；人标了「已签收」的，看标的那天。`from` 以前的不看。
 * 错单号的轨迹、人改成「运输中」之类的不算：人改得早，不等于发得早。
 */
export async function sentBefore(db: AppDb, packageIds: readonly string[], from: Date): Promise<Map<string, number>> {
  if (!packageIds.length) return new Map();
  const [tracks, marks] = await Promise.all([
    rowsOf(db, sql`SELECT e.object_id AS id, min(e.occurred_at) AS at FROM events e LEFT JOIN package_legs leg ON leg.package_id = e.object_id AND leg.seq = 1
      WHERE e.object_type = 'package' AND e.object_id IN (${sql.join([...new Set(packageIds)].map((id) => sql`${id}::uuid`), sql`, `)}) AND e.occurred_at >= ${from} AND ${TRACK} AND (leg.id IS NULL OR ${OWN})
      GROUP BY e.object_id`),
    arrivalEvents(db, packageIds),
  ]);
  const out = new Map(tracks.map((r) => [String(r.id), new Date(r.at!).getTime()]));
  for (const [id, { hand }] of marks) {
    const last = hand.at(-1);
    if (last?.done && last.at >= from.getTime()) out.set(id, Math.min(out.get(id) ?? Infinity, last.at));
  }
  return out;
}

/**
 * 现在这个单号查到已签收：件上的到手时间要是照别的单号记的（填错的单号写过「已签收」），清掉，
 * 对账时（stock/reconcile.ts）照这个单号重新取。对账只在件变成到手时取一次时间，中间没退回过在途的不会自己改。
 * 多出来的件对账不补到手时间，清了就一直空着，不动它。
 */
export async function dropOtherArrival(db: AppDb, packageId: string) {
  await db.execute(sql`
    UPDATE stock_units u SET received_at = NULL WHERE u.package_id = ${packageId} AND NOT u.surplus AND u.received_at IS NOT NULL AND (
      SELECT bool_or(${OWN} AND ${TRACK} AND ${past(Date.now())}) AND bool_or(e.occurred_at = u.received_at) AND NOT coalesce(bool_or(${OWN} AND e.occurred_at = u.received_at), false)
      FROM events e JOIN ${lastLeg(sql`e.object_id`)}
      WHERE e.object_type = 'package' AND e.object_id = u.package_id
    )`);
}
