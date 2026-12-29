/**
 * 订单备注里看板自己记的几句。以前从核实队列新建的单，会把它们接在商品名后面：
 * 「DEMO 杯；核实确认创建 #1a2b3c4d」；没有订单号的还有「以运单 X 作为订单键」。
 * 存着的不改，只在给人看、拿来当商品名之前去掉；人写的一个字不动。
 */
const OURS = "(?:核实(?:确认|拆分)创建 #[0-9a-f]{8}|以运单 [^；;\\n]{1,100} 作为订单键|批量确认：有运单缺订单键)";
/** 整段就是这几句的才算；两张单合并过，会接在中间 */
const SEGMENTS = new RegExp(`(?:^|[；;\\n])[ \\t]*${OURS}[ \\t]*(?=$|[；;\\n])`, "g");
/** 大多数备注里没有，几千单一起读时先粗看一眼 */
const MAYBE = /创建 #|作为订单键|批量确认：/;

/** 给人看的备注；全是这几句的，等于没写。 */
export function shownNote(notes: string | null | undefined): string | null {
  if (!notes || !MAYBE.test(notes)) return notes ?? null;
  const rest = notes.replace(SEGMENTS, "");
  return rest === notes ? notes : rest.replace(/^[；;\s]+/, "").trimEnd() || null;
}

/** 老单的商品名写在备注的第一段；没有是空的 */
export const notedName = (notes: string | null | undefined): string => shownNote(notes)?.split(/[；;\n]/)[0]?.trim() ?? "";
