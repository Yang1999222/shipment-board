/** mailIngest · 办不了的信：没有单号也没有订单号，又没说要人去办什么。 */
import { subjectNeedsAction } from "../../../src/domain/classify.ts";

/** 这类信在 source_records.process_result.reason 里的记号 */
export const NO_KEYS = "no_keys";

/**
 * 只在读不出任何单号时问。亚马逊的信读不出单号多半是识别漏了，留给人看；
 * 标题说要清关、补证件、取件的也留着。
 */
export function isDeadEnd(mail: { merchant?: string | null; subject?: string | null }): boolean {
  if (mail.merchant?.startsWith("amazon")) return false;
  if (/amazon|亚马逊|アマゾン/i.test(mail.subject ?? "")) return false;
  return !subjectNeedsAction(mail.subject);
}
