/**
 * MVP schema §4 — PostgreSQL / PGlite via Drizzle.
 */
import {
  customType,
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  doublePrecision,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { ShippingRate } from "../../src/domain/shippingRate.ts";

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    platform: text("platform").notNull(),
    /** 亚马逊站点怎么判断出来的（shared/domain/amazonSite.ts 的 SiteSource） */
    siteSource: text("site_source"),
    accountKey: text("account_key"),
    orderNo: text("order_no"),
    mergeKey: text("merge_key"),
    orderedAt: timestamp("ordered_at", { withTimezone: true }),
    currency: text("currency"),
    amount: numeric("amount", { precision: 18, scale: 4 }),
    fxRate: numeric("fx_rate", { precision: 18, scale: 8 }),
    status: text("status").notNull().default("待发货"),
    anomalyFlags: text("anomaly_flags").array().$type<string[]>().default([]),
    latestSummary: text("latest_summary"),
    expectedDeliveryDate: date("expected_delivery_date"),
    /**
     * v2.19.0 系统给的预计送达（邮件 / 导入 / 同步）。expectedDeliveryDate 被手动设定（字段锁）后，
     * 系统的新日期记在这里，「恢复系统估算」时拿回来。没手动设定时和 expectedDeliveryDate 一样。
     */
    systemEta: date("system_eta"),
    notes: text("notes"),
    /** The user's own note. Never written by mail ingest, imports or sync. */
    remark: text("remark"),
    /**
     * v2.17.0 积分（日本亚马逊等）：amount 始终是实付（已扣积分）。
     * pointsUsed 本单用掉的积分；pointsEarned 本单获得的积分（不抵扣本单）；
     * pointsStatus pending | received | revoked；preDiscountAmount 抵扣前应付（含税及运费），只用来核对。
     */
    pointsUsed: integer("points_used"),
    pointsEarned: integer("points_earned"),
    pointsStatus: text("points_status"),
    preDiscountAmount: numeric("pre_discount_amount", { precision: 18, scale: 4 }),
    /** Human attest that expected units/shipments are complete (§5.3 escape hatch). */
    fulfillmentConfirmedAt: timestamp("fulfillment_confirmed_at", {
      withTimezone: true,
    }),
    fulfillmentConfirmedBy: text("fulfillment_confirmed_by"),
    /** Field-level human locks: { notes: { locked, lockedAt, lockedBy }, ... }. */
    fieldLocks: jsonb("field_locks")
      .$type<Record<string, unknown>>()
      .default({}),
    /** Optimistic concurrency for human patches / sync (T11). */
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("orders_merge_key_uidx").on(t.mergeKey),
    index("orders_status_idx").on(t.status),
    index("orders_platform_idx").on(t.platform),
  ],
);

export const orderItems = pgTable("order_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  quantity: integer("quantity").notNull().default(1),
  unitPrice: numeric("unit_price", { precision: 18, scale: 4 }),
  sku: text("sku"),
  /** T17: cancelled lines drop out of fulfillment coverage. */
  cancelled: boolean("cancelled").notNull().default(false),
  raw: jsonb("raw"),
}, (t) => [index("order_items_order_idx").on(t.orderId)]);

export const packages = pgTable(
  "packages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    carrier: text("carrier"),
    trackingNo: text("tracking_no"),
    carrierTrackingKey: text("carrier_tracking_key"),
    stage: text("stage").notNull().default("pending_ship"),
    anomalyFlags: text("anomaly_flags").array().$type<string[]>().default([]),
    latestSummary: text("latest_summary"),
    expectedDeliveryDate: date("expected_delivery_date"),
    /** 手动选的到货方式 direct | forwarding；NULL = 自动判断（shared/domain/packageRoute.ts） */
    route: text("route"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("packages_tracking_idx").on(t.trackingNo),
    index("packages_carrier_tracking_key_idx").on(t.carrierTrackingKey),
  ],
);

/**
 * Independent transport segments for a physical package (§5.1).
 * `packages.stage` remains a denormalized mirror of the current open (or latest) leg.
 */
export const packageLegs = pgTable(
  "package_legs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    packageId: uuid("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull().default(1),
    carrier: text("carrier"),
    trackingNo: text("tracking_no"),
    carrierTrackingKey: text("carrier_tracking_key"),
    stage: text("stage").notNull().default("pending_ship"),
    origin: text("origin"),
    destination: text("destination"),
    latestSummary: text("latest_summary"),
    /** v3 合箱发出开的段：哪一箱（不设外键：箱子拆开时这一段会一起删掉） */
    consolidationId: uuid("consolidation_id"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("package_legs_package_idx").on(t.packageId),
    uniqueIndex("package_legs_package_seq_uidx").on(t.packageId, t.seq),
  ],
);

export const orderPackages = pgTable(
  "order_packages",
  {
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    packageId: uuid("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    linkSource: text("link_source").notNull().default("manual"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.packageId] }),
    index("order_packages_package_idx").on(t.packageId),
  ],
);

/** §5.2 / T08–T09: item quantity assigned to a package (no double-count across paths). */
export const orderItemAllocations = pgTable(
  "order_item_allocations",
  {
    orderItemId: uuid("order_item_id")
      .notNull()
      .references(() => orderItems.id, { onDelete: "cascade" }),
    packageId: uuid("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orderItemId, t.packageId] })],
);

export const consolidations = pgTable("consolidations", {
  id: uuid("id").defaultRandom().primaryKey(),
  forwarder: text("forwarder"),
  consolidationNo: text("consolidation_no"),
  warehouse: text("warehouse"),
  fee: numeric("fee", { precision: 18, scale: 4 }),
  currency: text("currency"),
  shippedAt: timestamp("shipped_at", { withTimezone: true }),
  /** open / split = 旧做法（另建出库包裹）；packed = 已合箱待填单号；shipped = 已填单号发出（v3） */
  status: text("status").default("open"),
  /** v3 这一箱的下一段单号，箱里每个包裹的新运输段都用它 */
  carrier: text("carrier"),
  trackingNo: text("tracking_no"),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * v3 后来发生的费用：转运费、补税等，挂在一箱或一个包裹上。
 * scope_id 不设外键（指向两张表）：删包裹、拆箱时由服务一起处理。
 */
export const costEntries = pgTable(
  "cost_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    kind: text("kind").notNull(), // forwarding_fee | import_tax | other
    scopeType: text("scope_type").notNull(), // consolidation | package
    scopeId: uuid("scope_id").notNull(),
    amount: numeric("amount", { precision: 18, scale: 4 }).notNull(),
    currency: text("currency").notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull(),
    /** 手动锁定的「1 单位原币 = ? 人民币」；空 = 按付款那天的汇率 */
    fxRate: numeric("fx_rate", { precision: 18, scale: 8 }),
    note: text("note"),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("cost_entries_scope_idx").on(t.scopeType, t.scopeId)],
);

export const consolidationPackages = pgTable(
  "consolidation_packages",
  {
    consolidationId: uuid("consolidation_id")
      .notNull()
      .references(() => consolidations.id, { onDelete: "cascade" }),
    packageId: uuid("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    role: text("role").notNull(), // inbound | outbound
  },
  (t) => [primaryKey({ columns: [t.consolidationId, t.packageId, t.role] })],
);

export const events = pgTable(
  "events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    objectType: text("object_type").notNull(), // order | package | consolidation
    objectId: uuid("object_id").notNull(),
    /** Optional §5.1 leg this scan belongs to (null = package-level / pre-legs). */
    packageLegId: uuid("package_leg_id"),
    eventType: text("event_type"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    summary: text("summary").notNull(),
    rawText: text("raw_text"),
    sourceRecordId: uuid("source_record_id"),
    fingerprint: text("fingerprint"),
    isUserConfirmed: boolean("is_user_confirmed").notNull().default(false),
  },
  (t) => [
    index("events_object_occurred_idx").on(
      t.objectType,
      t.objectId,
      t.occurredAt,
    ),
    index("events_package_leg_idx").on(t.packageLegId),
    uniqueIndex("events_fingerprint_uidx").on(
      t.objectType,
      t.objectId,
      t.fingerprint,
    ),
  ],
);

export const sourceRecords = pgTable(
  "source_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    source: text("source").notNull(), // gmail | qq_mail | api | manual | paste
    externalId: text("external_id").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    subject: text("subject"),
    sender: text("sender"),
    linkHosts: text("link_hosts"),
    storageUri: text("storage_uri"),
    rawText: text("raw_text"),
    classification: text("classification"),
    processStatus: text("process_status").notNull().default("pending"),
    processResult: jsonb("process_result"),
    dedupeKey: text("dedupe_key").notNull(),
    /** v3.15 哪一次拉进来的（sync_runs.id）；以前的信空着 */
    syncRunId: uuid("sync_run_id"),
    /** v3.15 哪个邮箱收的（设置里那个邮箱的 id）；以前的信空着 */
    mailboxId: text("mailbox_id"),
  },
  (t) => [uniqueIndex("source_records_dedupe_uidx").on(t.dedupeKey), index("source_records_run_idx").on(t.syncRunId), index("source_records_at_idx").on(t.receivedAt)],
);

/** v3.15 人在信上做的标记。单独一张：来信记录由收信那边写，重读一遍不能把标记冲掉。 */
export const mailMarks = pgTable("mail_marks", {
  sourceRecordId: uuid("source_record_id")
    .primaryKey()
    .references(() => sourceRecords.id, { onDelete: "cascade" }),
  /** todo 要处理 | done 已处理 | useless 没用；只写了备注的空着 */
  mark: text("mark"),
  note: text("note").notNull().default(""),
  /** 「要处理」对应的待办；待办勾完了就算已处理 */
  taskId: uuid("task_id"),
  markedAt: timestamp("marked_at", { withTimezone: true }).notNull().defaultNow(),
});

/** v3.15 点过「以后这个发件人都这样」的。address 是小写的完整地址。 */
export const mailSenderRules = pgTable("mail_sender_rules", {
  address: text("address").primaryKey(),
  /** useful 有用 | useless 没用 */
  rule: text("rule").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** v3.15 每个邮箱哪段时间完整读过。只读未读的、中途停的、没读完的不记。 */
export const mailCoverage = pgTable(
  "mail_coverage",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    mailboxId: text("mailbox_id").notNull(),
    /** chain = 「自上次拉取以来」一次接一次的那一段；window = 按日期拉的 */
    kind: text("kind").notNull(),
    fromAt: timestamp("from_at", { withTimezone: true }).notNull(),
    toAt: timestamp("to_at", { withTimezone: true }).notNull(),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("mail_coverage_box_idx").on(t.mailboxId)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    type: text("type").notNull(),
    title: text("title").notNull(),
    objectType: text("object_type"),
    objectId: uuid("object_id"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    status: text("status").notNull().default("open"),
    source: text("source").notNull().default("manual"),
    sourceRecordId: uuid("source_record_id"),
    /** v3.1 work = 工作待办，goods = 货物待办；空 = 按关联对象判断（挂在订单 / 包裹上的算货物） */
    kind: text("kind"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [index("tasks_status_due_idx").on(t.status, t.dueAt)],
);

/** v3.5 从飞书、Notion、Google Tasks 拉来的待办：对应外面哪一条，和上次两边一致时的样子。 */
export const taskExternals = pgTable(
  "task_externals",
  {
    taskId: uuid("task_id")
      .primaryKey()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** feishu | notion | google_tasks */
    provider: text("provider").notNull(),
    externalId: text("external_id").notNull(),
    /** Google Tasks 的清单编号 */
    container: text("container"),
    /** 上次一致时完成了没有 */
    done: boolean("done").notNull().default(false),
    /** 上次看到的外面的截止：日期（2026-12-25）或时间 */
    remoteDue: text("remote_due"),
    /** 上次一致时看板上的截止 */
    boardDueAt: timestamp("board_due_at", { withTimezone: true }),
    /** 外面删了、或不再分给我了：看板上收起，再出现时恢复 */
    gone: boolean("gone").notNull().default(false),
    /** 第几次有变动的同步；比 task-sync.json 里记的小 = 数据库恢复过旧备份 */
    mark: integer("mark").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("task_externals_provider_uidx").on(t.provider, t.externalId)],
);

/** 待办关联的文档（v2.8.0）：Google 云端硬盘文件或任意 https 链接。 */
export const taskLinks = pgTable(
  "task_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    /** Google 云端硬盘文件 id（链接认得出来时） */
    fileId: text("file_id"),
    title: text("title").notNull(),
    mimeType: text("mime_type"),
    /** 文件在 Google 那边最后修改的时间（关联时读到的） */
    modifiedAt: timestamp("modified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("task_links_task_idx").on(t.taskId)],
);

/** 我的转运（v2.9.0）：手动指定包裹走哪家转运商、哪个仓（自动识别不对时）。 */
export const packageForwarding = pgTable("package_forwarding", {
  packageId: uuid("package_id")
    .primaryKey()
    .references(() => packages.id, { onDelete: "cascade" }),
  /** myus | buyandship | jchere | other */
  forwarder: text("forwarder").notNull(),
  warehouse: text("warehouse"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * 标签与分类（v2.37.0，Stitch「设置 · 标签与分类」）：自己定义的标签（名字 + 颜色），
 * 一单可以打几个。name_key = 名字去空格、转小写，用来防重名（「礼物」和「 礼物 」算同一个）。
 */
export const tags = pgTable(
  "tags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    /** 色板里的名字（src/domain/tags.ts TAG_COLORS），不是色值 */
    color: text("color").notNull().default("slate"),
    sortOrder: integer("sort_order").notNull().default(0),
    /** v2.44.0 转运标签预设（battery / fragile / …，src/domain/shippingTags.ts）；自己建的为 null */
    preset: text("preset"),
    /** v2.44.0 显示在名字前的小图标（预设带，自己建的为 null） */
    icon: text("icon"),
    /** v2.44.0 自动识别关键词：命中商品名就打上 */
    keywords: text("keywords").array().$type<string[]>().notNull().default([]),
    /** v2.44.0 开了才按关键词自动打 */
    autoTag: boolean("auto_tag").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("tags_name_key_uq").on(t.nameKey), uniqueIndex("tags_preset_uq").on(t.preset)],
);

/**
 * v2.47.0 货物分类（两级）：parent_id 为空的是一级（有自己的颜色，最多 8 个），否则是二级（颜色跟一级）。
 * 二级可以设关键词并开自动归类。同一层不重名（唯一索引在迁移 0020 里，按 coalesce(parent_id) + name_key）。
 */
export const categories = pgTable(
  "categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    parentId: uuid("parent_id").references((): AnyPgColumn => categories.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    color: text("color").notNull().default("slate"),
    sortOrder: integer("sort_order").notNull().default(0),
    keywords: text("keywords").array().$type<string[]>().notNull().default([]),
    autoClassify: boolean("auto_classify").notNull().default(false),
    /** v3.1 上架几天没卖出算压货；空 = 用上级或全局的 */
    unsoldDays: integer("unsold_days"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("categories_parent_idx").on(t.parentId)],
);

/**
 * v2.47.0 订单 → 货物分类（每单最多一行）。category_id 为空 + manual = 用户明确设成「未分类」（不再自动归类）；
 * 没有这一行 = 还没归过类（自动归类会试）。source：manual / auto。
 */
export const orderCategories = pgTable(
  "order_categories",
  {
    orderId: uuid("order_id")
      .primaryKey()
      .references(() => orders.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    source: text("source").notNull().default("manual"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("order_categories_category_idx").on(t.categoryId)],
);

/** 订单 ↔ 标签（v2.37.0）。订单或标签删了，这里跟着删。 */
export const orderTags = pgTable(
  "order_tags",
  {
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    /**
     * v2.44.0 manual = 手动打的；auto = 按关键词自动打的；
     * dismissed = 被手动去掉了（不算这单的标签，也不再自动打回来）。
     */
    source: text("source").notNull().default("manual"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.tagId] }), index("order_tags_tag_idx").on(t.tagId)],
);

/**
 * 入仓信息（v2.35.0，Stitch「我的转运 · 合箱预览」）：入仓重量、入仓时间。
 * 入仓时间不填时按轨迹里第一条入仓记录算（server/services/packageInbound.ts）。
 */
export const packageInbound = pgTable("package_inbound", {
  packageId: uuid("package_id")
    .primaryKey()
    .references(() => packages.id, { onDelete: "cascade" }),
  /** kg，最多 3 位小数 */
  weightKg: numeric("weight_kg", { precision: 9, scale: 3 }),
  inboundAt: timestamp("inbound_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * 转运仓库（v2.18.0，Stitch「转运仓库」）：服务商仓和自己加的仓库。
 * 关联服务商（forwarder）填了就算服务商仓，没填算自定义仓。
 * 包裹在哪个仓仍记在 package_forwarding.warehouse（文字），和这里的 code 或 name 对上就算这个仓的包裹。
 * code 建好后不能改（包裹按它关联）。
 */
export const forwardingWarehouses = pgTable(
  "forwarding_warehouses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    /** myus | buyandship | jchere | other；null = 自定义仓 */
    forwarder: text("forwarder"),
    country: text("country").notNull(),
    city: text("city").notNull(),
    address: text("address").notNull(),
    recipient: text("recipient").notNull(),
    phone: text("phone").notNull(),
    freeDays: integer("free_days").notNull().default(0),
    /** 超期每天费用（0 = 不收） */
    overdueFee: numeric("overdue_fee", { precision: 12, scale: 2 }).notNull().default("0"),
    overdueCurrency: text("overdue_currency").notNull().default("CNY"),
    /** 入仓备注模板，可用 {客户} {仓码} {运单号} */
    noteTemplate: text("note_template"),
    /** v2.50.0 国际运费计费规则（src/domain/shippingRate.ts 的 ShippingRate）；null = 没设 */
    rate: jsonb("rate").$type<ShippingRate>(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("forwarding_warehouses_code_idx").on(t.code)],
);

/** 图片字节（PGlite 里读出来是 Uint8Array）。 */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
});

/**
 * 商品 / 运单图片（v2.13.0）。字节存在库里，跟着自动备份和「数据存放位置」一起走。
 * 浏览器上传前已缩到长边 ≤ 2560 px，另带一张 ≤ 320 px 的缩略图。
 *   kind = product（商品图，挂在订单 / 商品行上）· inbound（入库实拍）· delivery（签收照片），这两种挂在包裹上 ·
 *   label / order_shot / other（单据）· invoice（发票），挂在订单上，包裹可选，可以是 PDF（没有缩略图和宽高）。
 */
export const mediaImages = pgTable(
  "media_images",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    orderItemId: uuid("order_item_id").references(() => orderItems.id, { onDelete: "cascade" }),
    packageId: uuid("package_id").references(() => packages.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    isMain: boolean("is_main").notNull().default(false),
    fileName: text("file_name"),
    mimeType: text("mime_type").notNull(),
    width: integer("width"),
    height: integer("height"),
    byteSize: integer("byte_size").notNull(),
    data: bytea("data").notNull(),
    thumb: bytea("thumb"),
    /** upload | paste | url（从链接获取，v2.14.0）| import（表格导入，v2.14.0） */
    source: text("source").notNull().default("upload"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("media_images_order_idx").on(t.orderId), index("media_images_package_idx").on(t.packageId)],
);

export const reviewItems = pgTable("review_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  reason: text("reason").notNull(),
  candidates: jsonb("candidates"),
  proposed: jsonb("proposed"),
  sourceRecordId: uuid("source_record_id"),
  status: text("status").notNull().default("open"),
  resolution: jsonb("resolution"),
  resolvedBy: text("resolved_by"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  /** Optimistic concurrency for resolve (T11). */
  rowVersion: integer("row_version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  objectType: text("object_type"),
  objectId: uuid("object_id"),
  summary: text("summary").notNull(),
  diff: jsonb("diff"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** Per-order Notion mirror job + mapping (P4 + G1 T02–T04). */
export const notionMirrors = pgTable(
  "notion_mirrors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    notionPageId: text("notion_page_id"),
    notionUrl: text("notion_url"),
    mergeKey: text("merge_key"),
    payloadHash: text("payload_hash"),
    /**
     * pending | running | retry_wait | synced | failed | skipped |
     * uncertain | needs_attention
     */
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    /** Local order.rowVersion the mirror must catch up to. */
    targetVersion: integer("target_version").notNull().default(1),
    /** Last successfully mirrored order.rowVersion. */
    syncedVersion: integer("synced_version"),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("notion_mirrors_order_uidx").on(t.orderId),
    index("notion_mirrors_status_idx").on(t.status),
  ],
);

/** Batch sync run log (mail_sync | track_poll | notion_mirror). */
export const syncRuns = pgTable("sync_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  kind: text("kind").notNull(), // mail_sync | track_poll | notion_mirror | daily_sync
  mode: text("mode").notNull(), // manual | daily | job | all | retry | order
  status: text("status").notNull().default("running"), // running|ok|partial|failed
  total: integer("total").notNull().default(0),
  synced: integer("synced").notNull().default(0),
  failed: integer("failed").notNull().default(0),
  skipped: integer("skipped").notNull().default(0),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

/** Staging rows for Notion → local import (P4-1), not auto-applied. */
export const notionImportRows = pgTable(
  "notion_import_rows",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    notionPageId: text("notion_page_id").notNull(),
    mergeKey: text("merge_key"),
    flat: jsonb("flat").notNull(),
    status: text("status").notNull().default("staged"), // staged|applied|ignored
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("notion_import_page_uidx").on(t.notionPageId)],
);

/** G2 import closed loop: preview → commit with ledger digest + per-row resume. */
export const importBatches = pgTable(
  "import_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sourceKind: text("source_kind").notNull(), // notion_snapshot | …
    inputDigest: text("input_digest").notNull(),
    ledgerDigest: text("ledger_digest").notNull(),
    status: text("status").notNull().default("previewed"), // previewed|committing|committed|aborted
    idempotencyKey: text("idempotency_key"),
    /** Active commit lease owner (idempotency key or actor:nonce). */
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    summary: jsonb("summary"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    committedAt: timestamp("committed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("import_batches_idempotency_uidx").on(t.idempotencyKey),
    index("import_batches_status_idx").on(t.status),
  ],
);

export const importBatchItems = pgTable(
  "import_batch_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => importBatches.id, { onDelete: "cascade" }),
    sourceKey: text("source_key").notNull(),
    plannedAction: text("planned_action").notNull(), // create|matched|conflict|ignore
    /** planned|processing|committed|skipped|failed — processing is crash-recoverable. */
    status: text("status").notNull().default("planned"),
    reason: text("reason"),
    targetOrderId: uuid("target_order_id"),
    payload: jsonb("payload"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("import_batch_items_batch_source_uidx").on(
      t.batchId,
      t.sourceKey,
    ),
    index("import_batch_items_status_idx").on(t.status),
  ],
);

/**
 * T18: inbound mail/webhook accepted during write-freeze, flushed after unfreeze.
 */
export const deferredInbounds = pgTable(
  "deferred_inbounds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    kind: text("kind").notNull(), // track_webhook | mail_sync
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("pending"), // pending|processed|failed
    error: text("error"),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (t) => [index("deferred_inbounds_status_idx").on(t.status, t.kind)],
);

/** B2: last IMAP UID ingested per mailbox (host:user:folder) + UIDVALIDITY. */
export const mailCheckpoints = pgTable("mail_checkpoints", {
  mailboxKey: text("mailbox_key").primaryKey(),
  uidValidity: text("uid_validity").notNull(),
  lastUid: bigint("last_uid", { mode: "number" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Exchange rates, one row per day (Asia/Shanghai calendar day), USD based:
 * rates[X] = how many X one US dollar buys, as decimal strings.
 * source: "live" (today's quote, refreshed during the day) or "history"
 * (ECB reference rates backfilled for past order dates). Used to convert an
 * order's amount to CNY at the rate of its order date.
 */
export const fxRates = pgTable("fx_rates", {
  day: date("day").primaryKey(),
  source: text("source").notNull(),
  rates: jsonb("rates").$type<Record<string, string>>().notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * 成员 (team members, v1.7.0). Each signs in with their own name and password;
 * the shared access password (BOARD_API_TOKEN) stays the 管理员 login.
 * password_hash: scrypt (server/passwordHash.ts). password_changed_at signs
 * into the session cookie, so changing a password logs that member out.
 * Members are disabled, never deleted, so the audit log keeps their name.
 */
export const boardMembers = pgTable(
  "board_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull().default("member"),
    disabled: boolean("disabled").notNull().default(false),
    /**
     * v3.1 帮手（role = helper）能不能登录看这一列，disabled 固定为 true：
     * 退回 v3.0.x 后旧代码不认识 helper，会把他当普通成员而看到成本，所以让旧版直接拒绝登录。
     */
    helperActive: boolean("helper_active").notNull().default(false),
    passwordChangedAt: timestamp("password_changed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("board_members_name_key_idx").on(t.nameKey)],
);

export type OrderRow = typeof orders.$inferSelect;
export type PackageRow = typeof packages.$inferSelect;

/**
 * 订单列表变动记录（v2.1.0）：由触发器写入（server/db/migrate.ts 0007），
 * 看板列表据此只重查变了的订单。order_id = NULL 表示全部重算（汇率变了）。
 */
export const orderListChanges = pgTable("order_list_changes", {
  seq: bigserial("seq", { mode: "number" }).primaryKey(),
  orderId: uuid("order_id"),
});

/**
 * v2.23.0 自定义地名（运输地图「认不出的地名」）：物流里的一个词对应到哪里。
 * place_key 有值 = 就是看板自带地名表里的那个地方；否则用 label / lat / lon / country 当新地点。
 * ignored = 这个词不是地名，报告里不再列。
 */
export const customPlaces = pgTable(
  "custom_places",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    alias: text("alias").notNull(),
    placeKey: text("place_key"),
    label: text("label"),
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
    country: text("country"),
    ignored: boolean("ignored").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("custom_places_alias_idx").on(t.alias)],
);

/**
 * 常用商品（v2.28.0，Stitch「添加包裹 · 复用商品信息」）：添加包裹时勾「保存为常用商品」存下来，
 * 下次在抽屉顶部一键复用。同名（name_key：小写、空白合一）只存一条。
 * 商品图不存在这里：读的时候取同名商品最近的那张主图。使用次数也从台账里同名商品数出来。
 */
export const productPresets = pgTable(
  "product_presets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    nameKey: text("name_key").notNull(),
    name: text("name").notNull(),
    platform: text("platform"),
    forwarder: text("forwarder"),
    warehouse: text("warehouse"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("product_presets_name_key_idx").on(t.nameKey)],
);

/**
 * v2.31.0 最近删除：删掉的运单先整份存在这里（payload：被删的各表原行，图片字节 base64），
 * 30 天内可原样恢复，到期后清掉 payload。
 *
 * - packageId 为空：删的是没有包裹的订单卡片；
 * - orderDeleted：这一单的最后一个包裹也删了，订单本身一起删了（payload 里有订单）；
 * - keepBill：删的时候没勾「同时删除关联的账单记录」。订单删了的话账单仍按 bill 里的
 *   金额计入并标「已删除运单」；到期清理后这一行留着（state = purged，只剩 bill）。
 */
/**
 * v2.53.0 AI 操作日志：每次调用模型记一行摘要（来源、对象、模型、用量、费用、状态），
 * 不存对话原文，保存 90 天。kind = read（只读查询）| write（经你确认后执行的写操作）。
 * status：ok（只读完成）| executed（写操作已执行）| undone（已撤销）| failed。
 * undo：写操作撤销要用的数据（v2.53.0 还没有写操作）。
 */
export const aiCalls = pgTable(
  "ai_calls",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    source: text("source").notNull(),
    feature: text("feature"),
    kind: text("kind").notNull().default("read"),
    summary: text("summary").notNull(),
    objectRef: text("object_ref"),
    objectLabel: text("object_label"),
    model: text("model"),
    fallbackFrom: text("fallback_from"),
    status: text("status").notNull(),
    error: text("error"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costCny: doublePrecision("cost_cny").notNull().default(0),
    priced: boolean("priced").notNull().default(true),
    durationMs: integer("duration_ms").notNull().default(0),
    actor: text("actor"),
    beforeText: text("before_text"),
    afterText: text("after_text"),
    undo: jsonb("undo").$type<Record<string, unknown> | null>(),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    /** v2.56.0 回答下面点的「有用」up /「没用」down */
    feedback: text("feedback"),
  },
  (t) => [index("ai_calls_at_idx").on(t.at)],
);

/**
 * v2.54.0 运单 AI 解读：每个包裹存最近一次的结果（再打开不用重新花钱）。
 * event_count / last_event_at 记生成时看到的轨迹，轨迹变了页面提示「有新轨迹，可以刷新」。
 * task_state：建议的待办 created（已创建，task_id）| dismissed（忽略）| null。
 */
export const aiExplanations = pgTable("ai_explanations", {
  packageId: uuid("package_id").primaryKey(),
  model: text("model").notNull(),
  fallbackFrom: text("fallback_from"),
  fallbackReason: text("fallback_reason"),
  eventCount: integer("event_count").notNull().default(0),
  lastEventAt: timestamp("last_event_at", { withTimezone: true }),
  content: jsonb("content").$type<Record<string, unknown>>().notNull(),
  logId: uuid("log_id"),
  taskState: text("task_state"),
  taskId: uuid("task_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const deletedShipments = pgTable(
  "deleted_shipments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id").notNull(),
    packageId: uuid("package_id"),
    title: text("title").notNull(),
    trackingNo: text("tracking_no"),
    platform: text("platform"),
    stageBefore: text("stage_before"),
    orderDeleted: boolean("order_deleted").notNull().default(false),
    keepBill: boolean("keep_bill").notNull().default(true),
    bill: jsonb("bill").$type<Record<string, unknown> | null>(),
    payload: jsonb("payload").$type<Record<string, unknown[]> | null>(),
    /** trash（人删的）| merged（合并掉的，旧版看不到）| purged（只剩账单）。见 services/trashState.ts */
    state: text("state").notNull().default("trash"),
    deletedBy: text("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
    purgeAt: timestamp("purge_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("deleted_shipments_state_idx").on(t.state, t.deletedAt),
    index("deleted_shipments_order_idx").on(t.orderId),
  ],
);

/* ------------------------------------------------------------------ *
 * v3.1 进销存（M14，迁移 0028）。只有 server/services/stock/ 和 server/services/sales/ 写这些表。
 * 金额都是人民币，除非另有 currency 列。
 * ------------------------------------------------------------------ */

/** 只有一行（id = 1）：进销存的设置。 */
export const stockSettings = pgTable("stock_settings", {
  id: integer("id").primaryKey().default(1),
  /** 开始用进销存的时间：在这之前建的订单是旧货，成本标「约」。 */
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  /** 发货后几天没退货算已实现 */
  realizeDays: integer("realize_days").notNull().default(10),
  /** 上架几天没卖出算压货（全局默认；分类、品牌上可以单独设） */
  unsoldDays: integer("unsold_days").notNull().default(30),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const brands = pgTable(
  "brands",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    aliases: text("aliases").array().$type<string[]>().notNull().default([]),
    unsoldDays: integer("unsold_days"),
    /** 迁移 0040：manual 用户建的或改过的 · common 常见品牌表认出来的 · guessed 按商品名第一个词加的 */
    source: text("source").notNull().default("manual"),
    /** 迁移 0040：用户说过「这不是品牌」，以后不再认 */
    ignored: boolean("ignored").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("brands_name_key_uidx").on(t.nameKey)],
);

/** 迁移 0040：手动给商品定过的品牌，同名商品以后都沿用。brand_id 为空 = 用户说这个商品不标品牌。 */
export const productBrands = pgTable("product_brands", {
  nameKey: text("name_key").primaryKey(),
  name: text("name").notNull(),
  brandId: uuid("brand_id").references(() => brands.id, { onDelete: "cascade" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const salesChannels = pgTable(
  "sales_channels",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    /** 百分比，0.6 = 0.6%；空 = 还没设 */
    defaultFeeRate: numeric("default_fee_rate", { precision: 6, scale: 3 }),
    hasSkuField: boolean("has_sku_field").notNull().default(true),
    /** 导入表格的列对应：{ externalOrderNo: "订单编号", … } */
    importMapping: jsonb("import_mapping").$type<Record<string, string>>().notNull().default({}),
    sort: integer("sort").notNull().default(0),
    disabled: boolean("disabled").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("sales_channels_name_key_uidx").on(t.nameKey)],
);

/** 上架 / 商家编码：同款几件共用。 */
export const listings = pgTable(
  "listings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    skuCode: text("sku_code").notNull(),
    title: text("title").notNull(),
    titleKey: text("title_key").notNull(),
    listPrice: numeric("list_price", { precision: 18, scale: 2 }),
    channelIds: uuid("channel_ids").array().$type<string[]>().notNull().default([]),
    listedAt: timestamp("listed_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("listings_sku_code_uidx").on(t.skuCode), index("listings_title_key_idx").on(t.titleKey)],
);

/**
 * 库存单位：一件货一行，由 server/services/stock/reconcile.ts 按订单对账生成。
 * place / package_id / 成本是投影，不手改；sale_state 只由上架、卖出、出库改。
 * 商品行删了件跟着删，但被卖过的件有 sale_lines 挡着，删不掉。
 */
export const stockUnits = pgTable(
  "stock_units",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderItemId: uuid("order_item_id").notNull().references(() => orderItems.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    packageId: uuid("package_id").references(() => packages.id, { onDelete: "set null" }),
    /** transit | warehouse | inhand */
    place: text("place").notNull().default("transit"),
    /** unlisted | listed | sold | written_off */
    saleState: text("sale_state").notNull().default("unlisted"),
    needsCheck: boolean("needs_check").notNull().default(false),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    /** 商品价摊到这一件；空 = 没填成本（不是 0） */
    itemCostCny: numeric("item_cost_cny", { precision: 18, scale: 2 }),
    feesCny: numeric("fees_cny", { precision: 18, scale: 2 }).notNull().default("0"),
    costCny: numeric("cost_cny", { precision: 18, scale: 2 }),
    costApprox: boolean("cost_approx").notNull().default(false),
    /** 这一件的费用是按件数平分的（同箱有件没价格） */
    feesByCount: boolean("fees_by_count").notNull().default(false),
    /** 订单取消或数量改少后多出来的，但已经上架 / 卖出过，或单独记过费用，等人处理 */
    surplus: boolean("surplus").notNull().default(false),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    /** auto | manual */
    brandSource: text("brand_source"),
    listingId: uuid("listing_id").references(() => listings.id, { onDelete: "set null" }),
    receivedAt: timestamp("received_at", { withTimezone: true }),
    listedAt: timestamp("listed_at", { withTimezone: true }),
    soldAt: timestamp("sold_at", { withTimezone: true }),
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("stock_units_item_seq_uidx").on(t.orderItemId, t.seq),
    index("stock_units_state_idx").on(t.saleState, t.place),
    index("stock_units_package_idx").on(t.packageId),
    index("stock_units_listing_idx").on(t.listingId),
  ],
);

export const stockMoves = pgTable(
  "stock_moves",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    stockUnitId: uuid("stock_unit_id").notNull().references(() => stockUnits.id, { onDelete: "cascade" }),
    from: text("from_state"),
    to: text("to_state").notNull(),
    reason: text("reason").notNull(),
    note: text("note"),
    actor: text("actor").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("stock_moves_unit_idx").on(t.stockUnitId, t.at)],
);

export const salesImportBatches = pgTable("sales_import_batches", {
  id: uuid("id").defaultRandom().primaryKey(),
  channelId: uuid("channel_id").notNull().references(() => salesChannels.id),
  fileName: text("file_name"),
  rows: integer("rows").notNull().default(0),
  created: integer("created").notNull().default(0),
  updated: integer("updated").notNull().default(0),
  unmatched: integer("unmatched").notNull().default(0),
  actor: text("actor").notNull(),
  committedAt: timestamp("committed_at", { withTimezone: true }).notNull().defaultNow(),
});

/** 一笔卖出（可以含几件）。status: expected | realized | returned | cancelled */
export const sales = pgTable(
  "sales",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    channelId: uuid("channel_id").references(() => salesChannels.id),
    soldAt: timestamp("sold_at", { withTimezone: true }).notNull(),
    price: numeric("price", { precision: 18, scale: 2 }).notNull(),
    platformFee: numeric("platform_fee", { precision: 18, scale: 2 }).notNull().default("0"),
    shippingFee: numeric("shipping_fee", { precision: 18, scale: 2 }).notNull().default("0"),
    shippedAt: timestamp("shipped_at", { withTimezone: true }),
    externalOrderNo: text("external_order_no"),
    status: text("status").notNull().default("expected"),
    realizedAt: timestamp("realized_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /** manual | import */
    source: text("source").notNull().default("manual"),
    importBatchId: uuid("import_batch_id").references(() => salesImportBatches.id, { onDelete: "set null" }),
    note: text("note"),
    createdBy: text("created_by"),
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("sales_channel_external_uidx").on(t.channelId, t.externalOrderNo).where(sql`${t.externalOrderNo} IS NOT NULL`),
    index("sales_sold_at_idx").on(t.soldAt),
    index("sales_status_idx").on(t.status),
  ],
);

/** 卖出包含哪几件。active = 没取消、没退货；同一件同时只能在一笔有效卖出里。 */
export const saleLines = pgTable(
  "sale_lines",
  {
    saleId: uuid("sale_id").notNull().references(() => sales.id, { onDelete: "cascade" }),
    stockUnitId: uuid("stock_unit_id").notNull().references(() => stockUnits.id),
    active: boolean("active").notNull().default(true),
  },
  (t) => [
    primaryKey({ columns: [t.saleId, t.stockUnitId] }),
    uniqueIndex("sale_lines_active_unit_uidx").on(t.stockUnitId).where(sql`${t.active}`),
  ],
);

/** 半手动记下的市场价（P5）。 */
export const marketPrices = pgTable(
  "market_prices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    title: text("title").notNull(),
    titleKey: text("title_key").notNull(),
    listingId: uuid("listing_id").references(() => listings.id, { onDelete: "set null" }),
    source: text("source").notNull(),
    price: numeric("price", { precision: 18, scale: 2 }).notNull(),
    currency: text("currency").notNull(),
    url: text("url"),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: text("created_by"),
  },
  (t) => [index("market_prices_title_idx").on(t.titleKey, t.observedAt)],
);

/** AI 每日 / 每周小结（P5）。 */
export const aiSummaries = pgTable(
  "ai_summaries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    kind: text("kind").notNull(), // daily | weekly
    period: text("period").notNull(), // 2026-12-22 | 2026-W52
    content: text("content").notNull(),
    facts: jsonb("facts"),
    model: text("model"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("ai_summaries_kind_period_uidx").on(t.kind, t.period)],
);
