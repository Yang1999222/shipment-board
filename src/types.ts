export type Tone = "success" | "warning" | "danger" | "accent" | "neutral";

export type FilterTag = "active" | "watch" | "done";

export type FilterKey = "all" | FilterTag;

export type StepState = "done" | "current" | "pending";

export type OrderStatus =
  | "待发货"
  | "运输中"
  | "待取件"
  | "已签收"
  | "已取消"
  | "待核实"
  | string;

export interface ShipmentStep {
  title: string;
  detail?: string;
  state: StepState;
}

/** 来自 Notion「购物物流订单」或本地录入的一票 */
export interface Shipment {
  id: string;
  pageId: string;
  notionUrl: string;
  name: string;
  item: string;
  /** Full product line(s) for detail / 订单备注 (never card-truncated). */
  products?: string[];
  /** v3.11.0 一单分成几个包裹、分过：装着哪几样、一共几件（商品名、件数只写它自己的）。left：它还没分到东西，写的是这一单还没分出去的。金额、成本还是整单的，写的时候标「整单」 */
  packed?: { itemIds: string[]; units: number; left?: true };
  platform: string;
  orderId: string;
  carrier: string;
  /** v2.63.0 the package's carrier as saved (`carrier` above is for display, with the number). */
  carrierName?: string;
  trackingNo: string;
  status: OrderStatus;
  tone: Tone;
  filterTag: FilterTag;
  /** 按订单状态估算，不是承运商官方百分比 */
  pct: number;
  latest: string;
  /** 包裹自己最新那条轨迹的字（`latest` 没有时会用订单的顶上）；认阶段只看它 */
  packageLatest?: string | null;
  eventAt: string;
  /** 换上当前单号的时间（合箱发出、填后续单号）；停更从它和 eventAt 里晚的那个算起 */
  trackingSince?: string | null;
  /** 人点「完成 / 已到手」签收的：清单上才有「撤销」 */
  doneByHand?: boolean;
  eta: string;
  /** eta 是到转运仓的日期（走转运的，withArrivalKind 标的）；没有这一项就是送到手的 */
  etaAt?: "warehouse";
  amount: string;
  /** "≈ ¥123.45（11-03 汇率）" for a foreign-currency order; "" otherwise. */
  amountCny?: string;
  /** v2.65.0 订单金额折合人民币的数（人民币订单就是金额本身）；不知道 null。转运仓库合计用。 */
  amountCnyValue?: number | null;
  orderedAt: string;
  /** 录入看板的时间；没有下单日期时用它 */
  recordedAt?: string | null;
  note: string;
  /** The user's own note (备注) on the order; "" when none. */
  remark?: string;
  /** v2.37.0 订单上的标签 id（服务端顺序 = 标签排序） */
  tagIds?: string[];
  /** v2.37.0 标签名字和颜色（App 里由 attachTags 按标签列表填上；删掉的标签不在里面） */
  tags?: ShipmentTag[];
  /** v2.47.0 货物分类（二级）id；没归类的没有 */
  categoryId?: string | null;
  /** v2.47.0 分类名字、路径（「数码电子 › 耳机音频」）和颜色（App 里由 attachCategories 填上） */
  category?: ShipmentCategory;
  mailUrl: string;
  steps: ShipmentStep[];
  stepsNote?: string;
  /** notion 快照 / 浏览器本地 / 服务端 PGlite·Postgres */
  source?: "notion" | "server";
  serverOrderId?: string;
  serverPackageId?: string;
  /** 这一单的第几个包裹（从 1 数，按加进来的先后） */
  packageNo?: number;
  /** 这一单一共几个包裹 */
  packageTotal?: number;
  /** Raw package stage from server (transport segment). */
  packageStage?: string;
  /** Order-level status (may differ from package card label). */
  orderStatus?: string;
  /** Human confirmed expected shipments are complete (coverage escape hatch). */
  fulfillmentConfirmedAt?: string | null;
  fulfillmentConfirmedBy?: string | null;
  /** Sum of live item quantities when manifesto is known; only this parcel's units when `packed`. */
  expectedItemUnits?: number | null;
  /** Human-locked fields on the server order (T11). */
  fieldLocks?: Record<
    string,
    { locked?: boolean; lockedAt?: string; lockedBy?: string; reason?: string }
  > | null;
  rowVersion?: number;
}

export interface OrdersSnapshot {
  source: string;
  sourceUrl: string;
  databaseId: string;
  dataSourceId: string;
  syncedAt: string;
  asOfLabel: string;
  orders: Shipment[];
}

/** v2.37.0 运单上显示的一个标签 */
export type ShipmentCategory = { id: string; name: string; path: string; color: string; parentId: string | null };

export type ShipmentTag = {
  id: string;
  name: string;
  color: string;
  /** v2.44.0 转运标签预设 key（带电 battery、液体 liquid …）；自己建的没有 */
  preset?: string | null;
  /** v2.44.0 名字前的小图标 */
  icon?: string | null;
};
