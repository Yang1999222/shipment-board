/**
 * v3.7 重复订单接口的请求和响应。帮手不能用这两个接口；amount / currency 另外在服务里也按角色去掉。
 */

/** mail = 收邮件自动建的（件数可能认错）；manual = 人录的；unknown = 很早的单，没有记录 */
export type OrderSource = "mail" | "manual" | "unknown";
export const ORDER_SOURCE_LABEL: Record<OrderSource, string> = { mail: "邮件自动建", manual: "手动录入", unknown: "早期录入" };

export type DuplicateOrder = {
  id: string;
  orderNo: string | null;
  platform: string;
  status: string;
  name: string;
  /** 没取消的商品加起来几件 */
  quantity: number;
  amount: string | null;
  currency: string | null;
  packages: number;
  /** 包裹单号，照看板里记的写 */
  trackingNos: string[];
  createdDay: string;
  source: OrderSource;
  /** 有几件上过架、卖过或出过库 */
  traded: number;
  /** 默认保留这一张，件数也默认以它为准 */
  recommended: boolean;
  /** 默认分开留着：和推荐那张都不是邮件建的，商品名对不上，单号或金额也不一样，像是一个订单买了两样 */
  separate: boolean;
};
export type DuplicateGroup = { key: string; orderNo: string; orders: DuplicateOrder[] };

/** itemsFrom = 商品和件数以哪张为准；不写就是保留的那张。separateIds = 分开留着的，和保留的一起记成「不是重复的」。 */
export type MergeOrdersBody = { keepId: string; dropIds: string[]; itemsFrom?: string; separateIds?: string[] };
export type MergeDiffers = { field: string; kept: string; dropped: string };
export type MergeOrdersResult = {
  ok: true;
  keepId: string;
  /** 合掉几张 */
  merged: number;
  /** 刚才已经合并过了（点了两次） */
  already?: true;
  /** 从别的单补上的 */
  filled: string[];
  /** 两边都有、不一样，留下来的是保留那张的 */
  differs: MergeDiffers[];
  /** 要让人知道的特别处理 */
  notes: string[];
};
