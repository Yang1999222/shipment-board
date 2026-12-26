/** v3.9 看板里提到的信：标题、发件人、怎么打开（类型在 shared/contracts/mailRef.ts）。 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { MailRef, MailRefs } from "../../shared/contracts/mailRef.ts";
import { MAIL_REFS_MAX } from "../../shared/domain/mailLinks.ts";
import { TRADE_KEY, call } from "./stockApi.ts";

type Ids = { mails?: readonly (string | null | undefined)[]; orders?: readonly (string | null | undefined)[] };
const NONE: Omit<MailRefs, "ok"> = { mails: {}, orders: {} };
const tidy = (ids: Ids["mails"] = []) => [...new Set(ids.filter((id): id is string => Boolean(id)))].sort();

/** 合并、核实过以后跟着刷新：key 以 TRADE_KEY 开头 */
export const mailRefsKey = (ids: Ids) => [...TRADE_KEY, "mail-refs", tidy(ids.mails).join(), tidy(ids.orders).join()] as const;

export async function fetchMailRefs(ids: Ids): Promise<Omit<MailRefs, "ok">> {
  const parts = [...chunk("mails", tidy(ids.mails)), ...chunk("orders", tidy(ids.orders))];
  const got = await Promise.all(parts.map((q) => call<MailRefs>(`/api/mail/refs?${q}`)));
  return { mails: Object.assign({}, ...got.map((g) => g.mails)), orders: Object.assign({}, ...got.map((g) => g.orders)) };
}
const chunk = (key: string, ids: string[]) => Array.from({ length: Math.ceil(ids.length / MAIL_REFS_MAX) }, (_, i) => `${key}=${ids.slice(i * MAIL_REFS_MAX, (i + 1) * MAIL_REFS_MAX).join()}`);

/** 按信的编号查（mails），或按订单查和它有关的信（orders，新的在前）。没查到、没联网都是空的，不报错：这只是个入口。 */
export function useMailRefs(ids: Ids, enabled = true): Omit<MailRefs, "ok"> {
  const any = tidy(ids.mails).length + tidy(ids.orders).length > 0;
  const q = useQuery({ queryKey: mailRefsKey(ids), queryFn: () => fetchMailRefs(ids), enabled: enabled && any, placeholderData: keepPreviousData, retry: false });
  return (any && q.data) || NONE;
}

/** 几封里先给哪封：建单的那封；没有就是归给这一单的里最早的（多半是确认信），再没有才是只写着单号的。 */
export const leadMail = (mails: readonly MailRef[] | undefined): MailRef | undefined => mails?.find((m) => m.made) ?? mails?.findLast((m) => !m.named) ?? mails?.at(-1);

/** 这个包裹最近的消息是不是信里来的：最新那封信比最后一条轨迹还新，或者还没有轨迹。 */
export function newerMail(mails: readonly MailRef[] | undefined, eventAt: string | null | undefined): MailRef | undefined {
  const last = mails?.[0];
  return last && Date.parse(last.at) > (Date.parse(eventAt || "") || 0) ? last : undefined;
}
