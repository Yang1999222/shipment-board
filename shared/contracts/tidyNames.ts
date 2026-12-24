/** v3.7 旧数据的写法统一：GET / POST /api/tidy/names。 */
import type { NameKind } from "../domain/names.ts";

export type NameChange = {
  kind: NameKind | "orderNo";
  from: string;
  to: string;
  /** 平台、订单号按订单数；承运商按包裹数 */
  count: number;
};

export type UnknownPlatform = {
  orderId: string;
  orderNo: string | null;
  /** 商品名，给人认的 */
  name: string;
  /** 现在写的占位字，如「邮件导入」 */
  platform: string;
  /** 订单号看得出是亚马逊哪个站；看不出就是 null，不猜 */
  suggest: string | null;
};

/** 改了会和另一单撞成同一个订单号的，不改，要先合并。 */
export type NameConflict = { orderId: string; orderNo: string | null; name: string; platform: string; to: string };

export type TidyNames = {
  ok: true;
  changes: NameChange[];
  unknown: UnknownPlatform[];
  conflicts: NameConflict[];
  /** 要改平台或订单号写法的订单数 */
  orders: number;
};

export type TidyNamesBody = { apply: true; platforms?: Record<string, string> };

export type TidyNamesResult = {
  ok: true;
  /** 改了平台或订单号的订单 */
  orders: number;
  /** 改了承运商的包裹 */
  packages: number;
  /** 平台改对以后，从邮件补上了几单的价格 */
  priced: number;
  /** 这次没改的：和另一单撞了 */
  skipped: NameConflict[];
};
