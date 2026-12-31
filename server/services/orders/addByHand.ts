/**
 * 人给一单加一个有单号的包裹：「添加包裹」挂到已有订单、还没有包裹的单上填单号、接口（v3.13.0）。
 *
 * - 这一单有一个在等单号的：填的就是它，不另加一个，不然那个一直空着。承运商写的不一样，才是另外一个。
 * - 有几个在等的：说不准是哪个，请人到「包裹和商品」里填。
 * - 加好以后再照信看一遍：信里说的几个包裹，这下可能都对得上了。
 */
import type { PackageStage } from "../../../src/domain/types.ts";
import type { AppDb } from "../../db/client.ts";
import { waitingParcels } from "./emptyParcel.ts";
import { withOrder } from "./lock.ts";
import { packFromMails } from "./mailParcels.ts";
import { linkPackage } from "./packageOps.ts";
import { askWhich } from "./whichBox.ts";

type ByHand = { trackingNo: string; carrier?: string; stage?: PackageStage; linkSource?: string };
type Added = { ok: true; pkg: NonNullable<Awaited<ReturnType<typeof linkPackage>>>; /** 填进了原来等单号的那个 */ filled: boolean };

export function addNumbered(db: AppDb, orderId: string, input: ByHand): Promise<Added | { ok: false; message: string; /** 打开哪一单去填 */ open?: { orderId: string; packageId?: string } }> {
  return withOrder(db, orderId, async (tx) => {
    const waiting = await waitingParcels(tx, orderId);
    if (waiting.length > 1) return { ok: false as const, ...(await askWhich(tx, orderId, waiting.map((p) => p.id))) };
    // 有单号了就是在路上；已经到仓、待取的不往回改
    const stage = waiting[0] && waiting[0].stage !== "pending_ship" && input.stage === "in_transit" ? undefined : (input.stage ?? (waiting[0]?.stage === "pending_ship" ? "in_transit" : undefined));
    const pkg = await linkPackage(tx, orderId, { ...input, stage, linkSource: input.linkSource ?? "manual", fillEmpty: waiting[0]?.id });
    if (!pkg) return { ok: false as const, message: "没加上，请再试一次" };
    await packFromMails(tx, orderId);
    return { ok: true as const, pkg, filled: pkg.id === waiting[0]?.id };
  });
}
