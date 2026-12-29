/** 退款信里写的一笔钱，还没记进这一单。只有能看成本的角色拿得到。 */
export type RefundHint = {
  orderId: string;
  orderNo: string | null;
  platform: string;
  /** 商品名，给人认 */
  name: string;
  /** 说这一笔的信，几封说的是同一笔；最前面是照着填的那封 */
  mailIds: string[];
  /** 收信那天（北京时间），也当到账日期 */
  day: string;
  amount: string;
  currency: string;
  /** 已经退了；false = 信里说收到货以后才退 */
  done: boolean;
  /** 信里写的原因 */
  reason: string | null;
  /** 退的是税费、运费、差价，货还在手上 */
  kept: boolean;
  /** 说的是哪几件；看不出来是空的 */
  unitIds: string[];
};
