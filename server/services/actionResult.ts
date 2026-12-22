/** 库存、卖出、订单核对这类动作的结果：成功改了几条，或者为什么不行。 */
export type Done = { ok: true; changed: number };
export type StockFail = { ok: false; status: number; message: string };
export const fail = (status: number, message: string): StockFail => ({ ok: false, status, message });
