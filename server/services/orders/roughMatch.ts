/**
 * 按单号找订单、包裹时先在数据库里粗筛一遍，不用每来一封信就把整本台账读出来。
 * 只会多拿、不会漏：是不是同一个号，还由 shared/domain/orderNo.ts、sameOrder.ts 说了算。
 * 带中文、全角或看不见字符的写法数据库里不好统一，一律拿出来比。
 */
import { eq, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { orderNoKey } from "../../../shared/domain/orderNo.ts";

const notPlain = (col: AnyColumn) => sql`octet_length(${col}) <> char_length(${col})`;
/** orderNoKey 会去掉的分隔符 */
const GAPS = "-_. \t\n\r\v\f";

/** 可能和它是同一个订单号的；空 = 这个号太短，不拿来比。 */
export function maybeSameNo(col: AnyColumn, orderNo: string | null | undefined): SQL | undefined {
  const key = orderNoKey(orderNo);
  return key ? or(notPlain(col), sql`strpos(upper(translate(${col}, ${GAPS}, '')), ${key}) > 0`) : undefined;
}

/** 单号只留字母数字，大写。 */
export const trackingText = (v: unknown): string => String(v ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();

/** 和 trackingText 一样的比法，放在数据库里做。 */
export const sameTracking = (col: AnyColumn, no: string): SQL => eq(sql`upper(regexp_replace(${col}, '[^A-Za-z0-9]', '', 'g'))`, trackingText(no));
export const maybeSameTracking = (col: AnyColumn, no: string): SQL => or(notPlain(col), sameTracking(col, no))!;
