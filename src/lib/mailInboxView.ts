/** 「收到的邮件」页面的小规则（v3.15.0）：不连接口，好单独测。 */
import type { DayRange, MailCoverage, MailInbox, MailMark, MailMoved, MailRow, MailSenderRule } from "../../shared/contracts/mailInbox.ts";
import { COVERAGE_DAYS, KEEP_TITLE_DAYS } from "../../shared/domain/mailInbox.ts";
import { senderParts } from "../../shared/domain/mailLinks.ts";
import { platformName } from "../../shared/domain/names.ts";
import { hideLinks } from "../../shared/domain/needsAction.ts";
import { dayWindow, splitWindow, windowShort, type MailWindow } from "../domain/mailWindow.ts";
import { orderTime, orderTitle } from "./orderPick.ts";
import type { ApiOrder } from "./ordersApi.ts";
import { shanghaiMinute } from "./shanghaiTime.ts";

export const mailTitle = (m: Pick<MailRow, "ref" | "cleared">): string =>
  m.cleared ? `标题和发件人满 ${KEEP_TITLE_DAYS} 天，清掉了` : hideLinks(m.ref.subject).trim() || "没有标题的信";

/** 名字谁都能乱写，地址要一直写着 */
export function mailFrom(m: Pick<MailRow, "ref" | "cleared">): string {
  if (m.cleared) return "";
  const from = senderParts(m.ref.sender);
  return from ? [hideLinks(from.name), from.address].filter(Boolean).join(" · ") : "没记发件人";
}

/** 点亮着的那个标记 = 去掉它 */
export const nextMark = (now: MailMark | null, clicked: MailMark): MailMark | null => (now === clicked ? null : clicked);

export function runText(run: NonNullable<MailInbox["run"]>): string {
  const at = shanghaiMinute(Date.parse(run.at));
  return `只看${at ? ` ${at} 拉的` : ""}这一次${at ? "" : "拉的"}，一共 ${run.total} 封`;
}

export const SENDER_RULE_TEXT: Record<MailSenderRule["rule"], string> = { useful: "有用", useless: "没用" };
/** 「以后这个发件人都这样」问哪个地址：都是同一个发件人、还没记过一样的才问，不问是 null */
export function senderToRemember(mails: readonly Pick<MailRow, "address" | "rule">[], rule: MailSenderRule["rule"]): string | null {
  const address = mails[0]?.address;
  return address && mails.every((m) => m.address === address && m.rule !== rule) ? address : null;
}

type BoxCoverage = MailCoverage["mailboxes"][number];
/** sure = 确定没拉过；false = 说不准拉没拉全。windows = 补拉要分几次，早的在前 */
export type CoverageLine = { range: DayRange; sure: boolean; text: string; windows: MailWindow[] };

/** 一个邮箱没拉过的、说不准的日子，近的在前 */
export function coverageLines(box: Pick<BoxCoverage, "gaps" | "unsure">): CoverageLine[] {
  const line = (sure: boolean) => (range: DayRange): CoverageLine => {
    const w = dayWindow(range.from, range.to);
    return { range, sure, text: `${windowShort(w)}，${range.days} 天${sure ? "没拉过" : "，不确定拉没拉全"}`, windows: splitWindow(w) };
  };
  return [...box.gaps.map(line(true)), ...box.unsure.map(line(false))].sort((a, b) => (a.range.from < b.range.from ? 1 : -1));
}

/** 全拉过时的一句；还有没拉的、没接邮箱是空的 */
export const coverageText = (boxes: readonly Pick<BoxCoverage, "gaps" | "unsure">[]): string =>
  boxes.length && boxes.every((b) => !b.gaps.length && !b.unsure.length) ? `最近 ${COVERAGE_DAYS} 天（不算今天）的信都拉过了。` : "";

/** 原来那几单里，有没有要人看一眼的：被这封信改过，或者以前没记下来 */
export const leftToCheck = (left: MailMoved["left"]): boolean => left.some((o) => o.lines.length > 0 || !o.sure);

/** 给信选订单的选单（SearchPick）：新的在前，写出来的都能搜。now = 现在归在哪几单：只有一单的不用再列，归在几单上的能选出对的那一单 */
export function mailOrderOptions(orders: readonly ApiOrder[], now: readonly string[] = []): { id: string; label: string }[] {
  return orders
    .filter((o) => now.length !== 1 || o.id !== now[0])
    .sort((a, b) => orderTime(b) - orderTime(a))
    .map((o) => ({ id: o.id, label: [...new Set([o.orderNo, orderTitle(o), platformName(o.platform), ...(o.packages ?? []).map((p) => p.trackingNo)])].filter(Boolean).join(" · ") }));
}
