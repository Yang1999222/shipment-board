import type { ForwarderMailKind } from "../domain/forwarderMail.ts";

/** 转运商信里写的一笔费用，等人点了才记。只有能看成本的角色拿得到。 */
export type ForwarderFee = {
  mailId: string;
  /** 收信那天（北京时间），也当付款日期 */
  day: string;
  kind: ForwarderMailKind;
  /** 哪家转运商；认不出是空的 */
  forwarder: string | null;
  subject: string;
  /** 对上了包裹就只列对上的单号 */
  trackingNos: string[];
  weightText: string | null;
  amount: string | null;
  currency: string | null;
  orderIds: string[];
  packageIds: string[];
  /** 包裹里的货，给人认；对不上包裹是空的 */
  name: string;
  /** 不能记的原因；null = 能记 */
  reason: string | null;
  /** 能记，但要先看一眼的事（比如这里已经记过别的转运费） */
  note: string | null;
};
export type ForwarderFees = { ok: true; items: ForwarderFee[] };
export type ForwarderFeesDone = { ok: true; added: number; skipped: number };
