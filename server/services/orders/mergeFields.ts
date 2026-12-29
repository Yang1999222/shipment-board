/** 合并订单时，订单上的字段怎么补：保留的缺什么补什么，两边都有的以保留的为准，手动锁定的不动。纯函数。 */
import type { MergeDiffers } from "../../../shared/contracts/duplicates.ts";
import { siteFromPlatform } from "../../../shared/domain/amazonSite.ts";
import { platformKey, platformName } from "../../../shared/domain/names.ts";
import { cleanOrderNo } from "../../../shared/domain/orderNo.ts";
import { shownNote } from "../../../shared/domain/orderNote.ts";
import { isAmazonPlatform, isStandInPlatform, realAccount } from "../../../shared/domain/sameOrder.ts";
import type { FieldLocks } from "../../../src/domain/fields.ts";
import type { orders } from "../../db/schema.ts";
import { shanghaiDay } from "../fxRates.ts";

type Order = typeof orders.$inferSelect;
type Field = keyof Order;
export type MergedFields = { patch: Partial<Order>; /** 每个被合掉的单各补了哪些 */ filledBy: Map<string, Field[]>; filled: string[]; differs: MergeDiffers[]; notes: string[] };

const LABEL: Partial<Record<Field, string>> = {
  platform: "平台", amount: "金额", currency: "币种", orderedAt: "下单日期", expectedDeliveryDate: "预计日期", notes: "备注", remark: "我的备注", fxRate: "汇率", pointsUsed: "积分", fulfillmentConfirmedAt: "收齐确认",
};
const REMARK_MAX = 2000;

const blank = (v: unknown) => v == null || v === "";
const sameNumber = (a: unknown, b: unknown) => !blank(a) && !blank(b) && Number(a) === Number(b);
const money = (amount: string | null, currency: string | null) => `${Number(amount)}${currency ? ` ${currency}` : ""}`;
/** 只写了「亚马逊」、或没认出来时代填的：有更具体的就换。 */
const vaguePlatform = (p: string) => isStandInPlatform(p) || (isAmazonPlatform(p) && !siteFromPlatform(platformName(p)));

/** 把 b 接在 a 后面；b 已经在里面了就不重复接。 */
function joinText(a: string | null, b: string | null, sep: string): string | null {
  const x = a?.trim() ?? "";
  const y = b?.trim() ?? "";
  if (!y || x.includes(y)) return a;
  return x ? `${x}${sep}${y}` : y;
}

export function mergeFields(keep: Order, drops: readonly Order[], locksOf: (o: Order) => FieldLocks, itemNames: ReadonlySet<string>, /** 这个订单号还有别的单留着：整单的金额、积分不能补给其中一张 */ shared: boolean): MergedFields {
  const cur: Order = { ...keep };
  const locks: FieldLocks = { ...locksOf(keep) };
  const filledBy = new Map<string, Field[]>();
  const labels = new Set<string>();
  const differs: MergeDiffers[] = [];
  const notes: string[] = [];

  for (const d of drops) {
    const theirs = locksOf(d);
    const done: Field[] = [];
    const locked = (f: string) => Boolean(locks[f]?.locked);
    const put = <F extends Field>(f: F, v: Order[F]) => {
      cur[f] = v;
      done.push(f);
      if (LABEL[f]) labels.add(LABEL[f]);
      // 那边是人改过并锁住的，补过来也接着锁，免得又被邮件改掉
      if (theirs[f]?.locked) locks[f] = theirs[f];
    };
    const differ = (field: string, kept: string, dropped: string) => {
      if (!differs.some((x) => x.field === field && x.dropped === dropped)) differs.push({ field, kept, dropped });
    };

    if (!locked("platform") && vaguePlatform(cur.platform) && !vaguePlatform(d.platform)) {
      put("platform", d.platform);
      put("siteSource", d.siteSource);
    } else if (platformKey(cur.platform) !== platformKey(d.platform) && !vaguePlatform(d.platform)) differ("平台", cur.platform, d.platform);

    if (blank(cur.amount)) {
      // 金额和币种是一起的：币种锁成别的时不能只拿数字
      const fits = !shared && (blank(cur.currency) || cur.currency === d.currency || !locked("currency"));
      if (!blank(d.amount) && !locked("amount") && fits) {
        put("amount", d.amount);
        if (d.currency !== cur.currency && !blank(d.currency)) put("currency", d.currency);
        if (blank(cur.preDiscountAmount) && !blank(d.preDiscountAmount)) put("preDiscountAmount", d.preDiscountAmount);
      } else if (!blank(d.amount)) differ("金额", locked("amount") ? "没填（锁定了）" : "没填", money(d.amount, d.currency));
      else if (blank(cur.currency) && !blank(d.currency) && !locked("currency")) put("currency", d.currency);
    } else if (!blank(d.amount)) {
      if (blank(cur.currency) && !blank(d.currency) && sameNumber(cur.amount, d.amount) && !locked("currency")) put("currency", d.currency);
      if (!sameNumber(cur.amount, d.amount) || (cur.currency ?? "") !== (d.currency ?? cur.currency ?? "")) differ("金额", money(cur.amount, cur.currency), money(d.amount, d.currency));
    }
    if (blank(cur.fxRate) && !blank(d.fxRate) && cur.currency === d.currency) put("fxRate", d.fxRate);

    if (!shared && cur.pointsUsed == null && cur.pointsEarned == null && (d.pointsUsed != null || d.pointsEarned != null)) {
      put("pointsUsed", d.pointsUsed);
      put("pointsEarned", d.pointsEarned);
      put("pointsStatus", d.pointsStatus);
      if (blank(cur.preDiscountAmount) && !blank(d.preDiscountAmount) && sameNumber(cur.amount, d.amount)) put("preDiscountAmount", d.preDiscountAmount);
    } else if ((d.pointsUsed != null && d.pointsUsed !== cur.pointsUsed) || (d.pointsEarned != null && d.pointsEarned !== cur.pointsEarned)) {
      const text = (o: Order) => `用 ${o.pointsUsed ?? 0}、得 ${o.pointsEarned ?? 0}`;
      differ("积分", text(cur), text(d));
    }

    if (!cur.orderedAt && d.orderedAt && !locked("orderedAt")) put("orderedAt", d.orderedAt);
    else if (cur.orderedAt && d.orderedAt && shanghaiDay(cur.orderedAt) !== shanghaiDay(d.orderedAt)) differ("下单日期", shanghaiDay(cur.orderedAt), shanghaiDay(d.orderedAt));

    if (!cur.expectedDeliveryDate && d.expectedDeliveryDate && !locked("expectedDeliveryDate")) put("expectedDeliveryDate", d.expectedDeliveryDate);
    else if (cur.expectedDeliveryDate && d.expectedDeliveryDate && cur.expectedDeliveryDate !== d.expectedDeliveryDate) differ("预计日期", cur.expectedDeliveryDate, d.expectedDeliveryDate);
    if (!cur.systemEta && d.systemEta) put("systemEta", d.systemEta);

    // 收邮件建的单把商品名写在 notes 里，看板自己也会在后面记几句：那不是备注，不用接过来
    const said = shownNote(d.notes)?.trim();
    const wrote = said && !itemNames.has(said);
    if (said && !locked("notes") && (wrote ? !cur.notes?.includes(said) : !cur.notes)) put("notes", joinText(cur.notes, d.notes, "；"));
    else if (wrote && locked("notes") && !cur.notes?.includes(said)) differ("备注", shownNote(cur.notes) || "空（锁定了）", said);
    const remark = joinText(cur.remark, d.remark, "\n");
    if (remark !== cur.remark) {
      if ((remark?.length ?? 0) > REMARK_MAX) notes.push("「我的备注」接起来太长，后面的截掉了；原文在最近删除里还能找到。");
      put("remark", remark?.slice(0, REMARK_MAX) ?? null);
    }
    // 那张写的是「已取消」：说的是它自己，不补过来
    if (!cur.latestSummary && d.latestSummary && !/^(「.*」)?已取消$/s.test(d.latestSummary) && !locked("latestSummary")) put("latestSummary", d.latestSummary);
    if (!cur.fulfillmentConfirmedAt && d.fulfillmentConfirmedAt) {
      put("fulfillmentConfirmedAt", d.fulfillmentConfirmedAt);
      put("fulfillmentConfirmedBy", d.fulfillmentConfirmedBy);
    }
    if (!realAccount(cur.accountKey) && cur.accountKey !== (realAccount(d.accountKey) || null)) put("accountKey", realAccount(d.accountKey) || null);
    const flags = [...new Set([...(cur.anomalyFlags ?? []), ...(d.anomalyFlags ?? [])])];
    if (flags.length > (cur.anomalyFlags ?? []).length) put("anomalyFlags", flags);
    filledBy.set(d.id, done);
  }
  if (!locks.orderNo?.locked) cur.orderNo = cleanOrderNo(cur.orderNo) || cur.orderNo;
  cur.fieldLocks = locks;
  const patch = Object.fromEntries(Object.entries(cur).filter(([k, v]) => v !== keep[k as Field])) as Partial<Order>;
  return { patch, filledBy, filled: [...labels], differs, notes };
}
