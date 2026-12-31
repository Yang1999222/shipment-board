import { whichBoxText } from "../../../shared/domain/parcels.ts";
import type { AppDb } from "../../db/client.ts";
import { seesMoney } from "../stock/redact.ts";
import { readParcels } from "./parcels.ts";

/** 说不准是这几个里的哪一个，请人自己填：有几个、差在哪、到哪里填。open：打开哪一单（在等单号的头一个包裹） */
export async function askWhich(db: AppDb, orderId: string, ids: readonly string[], trackingNo?: string): Promise<{ message: string; open: { orderId: string; packageId?: string } }> {
  const read = await readParcels(db, orderId);
  const apart = read.ok ? whichBoxText(read.view, ids, seesMoney()) : "";
  const first = read.ok ? read.view.parcels.find((p) => ids.includes(p.id))?.id : undefined;
  return {
    message: `这一单有 ${ids.length} 个包裹在等单号，${ids.length === 1 ? "写着的快递和信里的不一样，" : ""}说不准${trackingNo ? ` ${trackingNo} ` : ""}是哪一个。${apart}打开这一单，在「包裹和商品」里填到对应的包裹`,
    open: { orderId, ...(first ? { packageId: first } : {}) },
  };
}
