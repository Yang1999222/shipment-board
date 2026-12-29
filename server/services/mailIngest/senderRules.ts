/** v3.15 记住的发件人：点过「以后这个发件人都这样」的。只按完整的发件地址认，不按域名，免得一家店的广告地址连累发货信。 */
import { inArray } from "drizzle-orm";
import { senderAddresses } from "../../../shared/domain/mailCompanies.ts";
import type { AppDb } from "../../db/client.ts";
import { mailSenderRules } from "../../db/schema.ts";

export type SenderRule = "useful" | "useless";
/** 按「没用」收起来的信，在 process_result.reason 里的记号 */
export const SENDER_USELESS = "sender_useless";

/** 正好一个发件地址的才能记住；写了几个、或者没记下的是 null */
export function oneAddress(sender: string | null | undefined): string | null {
  const all = [...new Set(senderAddresses(sender).map((a) => a.address))];
  return all.length === 1 && all[0]!.lastIndexOf("@") > 0 ? all[0]! : null;
}

export async function ruleOf(db: AppDb, sender: string | null | undefined): Promise<SenderRule | null> {
  const address = oneAddress(sender);
  if (!address) return null;
  const [row] = await db.select({ rule: mailSenderRules.rule }).from(mailSenderRules).where(inArray(mailSenderRules.address, [address]));
  return row?.rule === "useful" || row?.rule === "useless" ? row.rule : null;
}
