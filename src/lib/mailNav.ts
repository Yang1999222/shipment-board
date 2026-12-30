import type { MailInboxQuery } from "../../shared/contracts/mailInbox.ts";
import { markFreshPage } from "./freshPage.ts";
import type { ApiTask } from "./tasksApi.ts";

/** v3.15.0 打开「收到的邮件」时带的目标：某一次拉的（run）、某一封信（id）、某一种（state）。 */
export type MailTarget = Pick<MailInboxQuery, "run" | "id" | "state">;
let pending: MailTarget = {};

export function presetMail(target: MailTarget) {
  pending = target;
  markFreshPage("mail");
}

export function takeMail(): MailTarget {
  const t = pending;
  pending = {};
  return t;
}

/** 在信上标「要处理」建的待办，说的是哪封信；别的待办是 null */
export const taskMailId = (t: Pick<ApiTask, "objectType" | "objectId">): string | null => (t.objectType === "source_record" ? t.objectId : null);
