/** v3.15 「收到的邮件」：状态和标记怎么叫。页面和服务端都用这一份。 */
import type { MailMark, MailState } from "../contracts/mailInbox.ts";

export const MAIL_STATE_TEXT: Record<MailState, string> = {
  known: "已识别",
  review: "等你核实",
  missed: "没认出来",
  payment: "付款通知",
  failed: "没读成功",
  other: "跟买货无关",
};
/** 列的先后；other 单独收起来 */
export const MAIL_STATES: readonly MailState[] = ["known", "review", "missed", "payment", "failed", "other"];

export const MAIL_MARK_TEXT: Record<MailMark, string> = { todo: "要处理", done: "已处理", useless: "没用" };
export const MAIL_MARKS: readonly MailMark[] = ["todo", "done", "useless"];

/** 跟买货无关的信，标题和发件人留几天 */
export const KEEP_TITLE_DAYS = 90;
/** 备注最多几个字 */
export const MAIL_NOTE_MAX = 200;
/** 一次最多标几封 */
export const MAIL_MARK_BATCH = 200;
/** 「没拉过的日子」往回看几天 */
export const COVERAGE_DAYS = 90;

/** 拉完那一行：「认出 3 封，2 封等你看，13 封跟买货无关」 */
export function mailCountsText(c: Record<MailState, number>): string {
  const look = c.review + c.missed + c.failed;
  return [c.known && `认出 ${c.known} 封`, look && `${look} 封要你看`, c.payment && `${c.payment} 封付款通知`, c.other && `${c.other} 封跟买货无关`].filter(Boolean).join("，");
}
