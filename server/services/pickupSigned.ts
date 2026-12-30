/**
 * 轨迹写着到了国内自提点的，按「已签收」算（用户 2026-12-29 定的；怎么认在 shared/domain/pickupPoint.ts）。
 *
 * - 查件、推送写完轨迹以后看一遍（trackRefresh.ts）。看的是库里最新那条，供应商这次没给新的也一样，所以以前就停在自提点的，下一次查件就改过来。
 * - 时间线里记一条「到了自提点，按已签收算」，时间和那条轨迹一样：到手日期就是到自提点那天。「最新动态」还是承运商那一句，取件码、地址在里面。
 * - 能撤销，和人点的「已签收」同一个「撤销」。人说过还没签收的（撤销了、改了阶段），不再替他改回去；换了单号重新算。
 * - 算成已签收以后黄灯就没了，怕忘了去拿：留一条「去取件」的待办。人点了「已签收」、快递说签收了，就自动勾掉；撤销了再放回来。
 */
import { and, desc, eq, gte, or, sql } from "drizzle-orm";
import { pickupLines } from "../../shared/domain/pickupPoint.ts";
import { eventFingerprint } from "../../src/lib/eventDedupe.ts";
import { apiOrderToShipments } from "../../src/lib/serverOrders.ts";
import type { AppDb } from "../db/client.ts";
import { auditLogs, events, orderPackages, packages, tasks } from "../db/schema.ts";
import { PICKUP_EVENT, recentOwnLines } from "./lastTrack.ts";
import { listOrdersByIds } from "./orders/queries.ts";
import { ensurePackageLeg } from "./packageLegs.ts";
import { createTask } from "./tasks.ts";

const SUMMARY = "到了自提点，按已签收算";
/** 到了超过这么多天的不再提醒：多半早就取了，升级以后不一下子冒出一堆。 */
const REMIND_DAYS = 7;

/** 在国内自提点等着取的那条轨迹是什么时候的；不是这种，或者人说过还没签收，返回 null。 */
export async function arrivedAtPickup(db: AppDb, packageId: string): Promise<{ at: Date; text: string } | null> {
  const lines = await recentOwnLines(db, packageId);
  const waiting = pickupLines(lines.map((l) => l.text));
  if (!waiting) return null;
  // 后面又来「提醒取件」的，还算到的那天
  const first = lines[waiting - 1]!;
  const [said] = await db
    .select({ at: events.receivedAt })
    .from(events)
    .where(and(
      eq(events.objectType, "package"),
      eq(events.objectId, packageId),
      or(eq(events.eventType, "user_complete_undo"), and(eq(events.eventType, "user_stage_correct"), sql`${events.summary} !~ '→ 已签收（'`)),
    ))
    .orderBy(desc(events.receivedAt))
    .limit(1);
  return said && said.at.getTime() >= first.saved ? null : { at: first.at, text: first.text };
}

/** 改成已签收以后记两笔：时间线一条，操作记录一条（撤销时照它恢复原来的阶段）。 */
export async function notePickupSigned(db: AppDb, packageId: string, from: string | null, line: { at: Date; text: string }): Promise<void> {
  const leg = await ensurePackageLeg(db, packageId);
  await db
    .insert(events)
    .values({
      objectType: "package",
      objectId: packageId,
      packageLegId: leg?.id,
      eventType: PICKUP_EVENT,
      occurredAt: line.at,
      summary: SUMMARY,
      fingerprint: eventFingerprint({ time: line.at.toISOString(), description: SUMMARY }),
    })
    .onConflictDoNothing();
  await db.insert(auditLogs).values({
    actor: "system",
    action: "package.pickup_signed",
    objectType: "package",
    objectId: packageId,
    summary: `${SUMMARY}：${line.text}`.slice(0, 300),
    diff: { from, to: "delivered" },
  });
  if (Date.now() - line.at.getTime() <= REMIND_DAYS * 86_400_000) await remindToCollect(db, packageId);
}

/** 看板自己记的「去取件」，人写的待办不碰。 */
const REMINDER = "track";
const isReminder = and(eq(tasks.type, "pickup"), eq(tasks.source, REMINDER), eq(tasks.objectType, "package"));
const reminders = (packageId: string, status: string) => and(isReminder, eq(tasks.objectId, packageId), eq(tasks.status, status));

/**
 * 标题只写商品名（和看板上同一个写法），不写取件码：待办可能放进用户自己的日历。
 * 同一个单号的几个包裹（合了箱的）是一件实物，只留一条，商品名并在一起。
 */
async function remindToCollect(db: AppDb, packageId: string): Promise<void> {
  const [link] = await db.select({ orderId: orderPackages.orderId }).from(orderPackages).where(eq(orderPackages.packageId, packageId)).limit(1);
  const [order] = link ? await listOrdersByIds(db, [link.orderId], "board") : [];
  const card = order && apiOrderToShipments(JSON.parse(JSON.stringify(order))).find((s) => s.serverPackageId === packageId);
  const name = (card?.name || "包裹").slice(0, 80);
  const [open] = await db
    .select({ id: tasks.id, title: tasks.title })
    .from(tasks)
    .innerJoin(packages, eq(packages.id, tasks.objectId))
    .where(and(isReminder, eq(tasks.status, "open"), sql`(${packages.id} = ${packageId} OR ${packages.trackingNo} = (SELECT tracking_no FROM packages WHERE id = ${packageId}))`))
    .limit(1);
  if (!open) await createTask(db, { type: "pickup", title: `去取件：${name}`, objectType: "package", objectId: packageId, source: REMINDER, actor: "system" });
  else if (!open.title.includes(name)) await db.update(tasks).set({ title: `${open.title}、${name}`.slice(0, 200) }).where(eq(tasks.id, open.id));
}

/** 东西到手了：「去取件」勾掉。 */
export async function collected(db: AppDb, packageId: string): Promise<void> {
  await db.update(tasks).set({ status: "done", completedAt: new Date() }).where(reminders(packageId, "open"));
}

/** 「已签收」撤销了，还没到手：标的时候、那以后勾掉的「去取件」放回来。库里的时间比程序的细，差一秒以内的也算。 */
export async function notCollected(db: AppDb, packageId: string, since: Date): Promise<void> {
  await db.update(tasks).set({ status: "open", completedAt: null }).where(and(reminders(packageId, "done"), gte(tasks.completedAt, new Date(since.getTime() - 1000))));
}
