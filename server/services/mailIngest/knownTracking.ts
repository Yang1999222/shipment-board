/** mailIngest · 单号已经在看板里的信：并进那几单。 */
import type { MailExtract } from "../../../src/domain/extract.ts";
import type { AppDb } from "../../db/client.ts";
import { applyMailExtractUpdate, type TrackingOwner } from "../orders.ts";
import { listedByHand } from "../orders/touched.ts";
import { newerArrivalKnown } from "./arrivals.ts";

type KnownMail = {
  extracted: Pick<MailExtract, "eta" | "statusHint" | "merchant" | "itemName">;
  receivedAt: Date;
  items?: { name: string; quantity: number; unitPrice?: number }[];
};

/**
 * 只更新到货日和物流状态。金额和下单时间不动：快递信里的钱多半是税费，不是货款。
 * 商品名只信亚马逊的信，而且这个单号只挂着一单。
 */
export async function applyKnownTracking(db: AppDb, known: TrackingOwner[], mail: KnownMail) {
  const { extracted: e } = mail;
  const orderIds = [...new Set(known.map((k) => k.orderId))];
  const named = orderIds.length === 1 && Boolean(e.merchant?.startsWith("amazon"));
  let first: Awaited<ReturnType<typeof applyMailExtractUpdate>> | undefined;
  for (const orderId of orderIds) {
    // 前一段的旧单号「已送达」是送到仓，不是到手：只认包裹现在的单号
    const current = known.find((k) => k.orderId === orderId && k.current);
    const eta = current && e.eta && !(await newerArrivalKnown(db, orderId, mail.receivedAt)) ? e.eta : undefined;
    const r = await applyMailExtractUpdate(db, orderId, {
      ...(current ? { status: e.statusHint, latestSummary: e.statusHint || undefined, package: { trackingNo: current.no, stage: "in_transit" as const } } : {}),
      expectedDeliveryDate: eta,
      ...(named ? { notes: e.itemName || undefined, items: mail.items, unmatched: mail.items?.length && (await listedByHand(db, orderId)) ? ("skip" as const) : undefined } : {}),
      actor: "mail_job",
      matchReason: "tracking_fallback",
    });
    if (!r.ok) return r;
    first ??= r;
  }
  return first ?? { ok: false as const, message: "订单不存在" };
}
