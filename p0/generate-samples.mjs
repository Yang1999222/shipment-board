#!/usr/bin/env node
/**
 * Generate 50 desensitized mail samples + expected JSON under p0/samples/.
 * Synthetic data only — no real PII / real message IDs from production.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const emailsDir = join(root, "samples", "emails");
const expectedDir = join(root, "samples", "expected");
mkdirSync(emailsDir, { recursive: true });
mkdirSync(expectedDir, { recursive: true });

/** @typedef {{
 *  id: string,
 *  scenario: string,
 *  tags: string[],
 *  source: string,
 *  subject: string,
 *  from: string,
 *  bodyText: string,
 *  receivedAt: string,
 *  expected: Record<string, unknown>
 * }} SampleDef */

/** @type {SampleDef[]} */
const defs = [];

function add(partial) {
  const n = defs.length + 1;
  const id = String(n).padStart(3, "0");
  defs.push({
    id,
    source: partial.source ?? "gmail",
    externalId: `syn-${id}-${partial.scenario}`,
    receivedAt: partial.receivedAt ?? `2026-10-${String((n % 28) + 1).padStart(2, "0")}T10:00:00+08:00`,
    ...partial,
  });
}

// —— Amazon.co.jp: order → split ship → customs → partial deliver ——
add({
  scenario: "amzjp_order",
  tags: ["amazon.co.jp", "order", "create"],
  subject: "Amazon.co.jp ご注文の確認（注文番号 250-9001001-1001001）",
  from: "auto-confirm@amazon.co.jp",
  bodyText:
    "注文番号: 250-9001001-1001001\n商品: Acme Fit Band ×4\n合計: JPY 44000\nご注文ありがとうございます。",
  expected: {
    classification: "order",
    action: "create_or_update_order",
    match: { result: "create", reason: "no_match" },
    extract: {
      platform: "Amazon.co.jp",
      orderNo: "250-9001001-1001001",
      mergeKey: "Amazon.co.jp｜250-9001001-1001001",
      currency: "JPY",
      amount: 44000,
      items: [{ name: "Acme Fit Band", quantity: 4 }],
      statusHint: "待发货",
    },
    review: null,
    tasks: [],
  },
});

for (let i = 1; i <= 4; i++) {
  const tracking = `ESECMJ109000100${i}`;
  add({
    scenario: `amzjp_split_ship_${i}`,
    tags: ["amazon.co.jp", "shipment", "split"],
    subject: `発送のお知らせ：Acme Fit Band（${i}/4）`,
    from: "shipment-tracking@amazon.co.jp",
    bodyText: `注文番号: 250-9001001-1001001\n追跡番号: ${tracking}\n配送業者: ECMS\n同一注文が分割発送されています（${i}/4）。`,
    expected: {
      classification: "shipment",
      action: "link_package",
      match: { result: "update", reason: "exact_merge_key" },
      extract: {
        platform: "Amazon.co.jp",
        orderNo: "250-9001001-1001001",
        mergeKey: "Amazon.co.jp｜250-9001001-1001001",
        carrier: "ECMS",
        trackingNo: tracking,
        packageIndex: i,
        packageTotal: 4,
        statusHint: "运输中",
      },
      review: null,
      tasks: [],
      orderStatusAfter: i < 4 ? "运输中" : "运输中",
    },
  });
}

add({
  scenario: "amzjp_customs_action",
  tags: ["amazon.co.jp", "action_required", "customs", "split"],
  subject: "清关资料待提交｜ECMS ESECMJ1090001001",
  from: "noreply@ecms-express.example",
  bodyText:
    "订单 250-9001001-1001001 需在 7 天内提交中文姓名/地址信息（身份证仅用于清关，系统不落库）。跟踪号 ESECMJ1090001001。",
  expected: {
    classification: "action_required",
    action: "create_task",
    match: { result: "update", reason: "exact_merge_key" },
    extract: {
      platform: "Amazon.co.jp",
      orderNo: "250-9001001-1001001",
      mergeKey: "Amazon.co.jp｜250-9001001-1001001",
      carrier: "ECMS",
      trackingNo: "ESECMJ1090001001",
      anomalyFlags: ["customs_docs_required"],
    },
    review: null,
    tasks: [
      {
        type: "customs",
        title: "提交清关资料",
        dueInDays: 7,
        source: "rule",
      },
    ],
  },
});

add({
  scenario: "amzjp_partial_delivered",
  tags: ["amazon.co.jp", "tracking", "partial_sign"],
  subject: "配達完了：ESECMJ1090001001 / ESECMJ1090001002",
  from: "shipment-tracking@amazon.co.jp",
  bodyText:
    "注文番号: 250-9001001-1001001\nESECMJ1090001001 配達完了\nESECMJ1090001002 配達完了\n其余 2 票仍在运输中。",
  expected: {
    classification: "tracking",
    action: "update_events",
    match: { result: "update", reason: "exact_merge_key" },
    extract: {
      platform: "Amazon.co.jp",
      orderNo: "250-9001001-1001001",
      mergeKey: "Amazon.co.jp｜250-9001001-1001001",
      deliveredTrackingNos: ["ESECMJ1090001001", "ESECMJ1090001002"],
    },
    review: null,
    orderStatusAfter: "部分签收",
    tasks: [],
  },
});

// —— Duplicate mail ——
add({
  scenario: "duplicate_same_external_id",
  tags: ["dedupe", "repeat"],
  source: "gmail",
  subject: "Amazon.co.jp ご注文の確認（注文番号 250-9001001-1001001）",
  from: "auto-confirm@amazon.co.jp",
  bodyText:
    "注文番号: 250-9001001-1001001\n商品: Acme Fit Band ×4\n合計: JPY 44000",
  expected: {
    classification: "order",
    action: "noop_dedupe",
    match: { result: "update", reason: "exact_merge_key" },
    dedupe: { alreadyProcessed: true },
    extract: {
      platform: "Amazon.co.jp",
      orderNo: "250-9001001-1001001",
      mergeKey: "Amazon.co.jp｜250-9001001-1001001",
    },
    review: null,
    tasks: [],
  },
});

// Force same external id as first sample for dedupe scenario expectation note
defs[defs.length - 1].externalId = "syn-001-amzjp_order";

// —— Old event must not overwrite ——
add({
  scenario: "old_event_stale",
  tags: ["events", "old_event"],
  subject: "延迟投递的旧轨迹｜ESECMJ1090001001",
  from: "track@carrier.example",
  receivedAt: "2026-11-10T12:00:00+08:00",
  bodyText:
    "跟踪号 ESECMJ1090001001\n事件时间: 2026-10-05T08:00:00+08:00\n摘要: 已揽收（旧事件）\n订单 250-9001001-1001001",
  expected: {
    classification: "tracking",
    action: "append_event_only",
    match: { result: "update", reason: "exact_merge_key" },
    extract: {
      platform: "Amazon.co.jp",
      orderNo: "250-9001001-1001001",
      mergeKey: "Amazon.co.jp｜250-9001001-1001001",
      trackingNo: "ESECMJ1090001001",
      event: {
        occurredAt: "2026-10-05T08:00:00+08:00",
        summary: "已揽收（旧事件）",
      },
      currentProgressOccurredAt: "2026-11-01T09:00:00+08:00",
      shouldUpdateLatestProgress: false,
    },
    review: null,
    tasks: [],
  },
});

add({
  scenario: "newer_event_applies",
  tags: ["events", "new_event"],
  subject: "最新轨迹｜ESECMJ1090001001 派送中",
  from: "track@carrier.example",
  bodyText:
    "跟踪号 ESECMJ1090001001\n事件时间: 2026-11-02T15:30:00+08:00\n摘要: 派送中\n订单 250-9001001-1001001",
  expected: {
    classification: "tracking",
    action: "update_events",
    match: { result: "update", reason: "exact_merge_key" },
    extract: {
      platform: "Amazon.co.jp",
      orderNo: "250-9001001-1001001",
      mergeKey: "Amazon.co.jp｜250-9001001-1001001",
      event: {
        occurredAt: "2026-11-02T15:30:00+08:00",
        summary: "派送中",
      },
      currentProgressOccurredAt: "2026-11-01T09:00:00+08:00",
      shouldUpdateLatestProgress: true,
    },
    review: null,
    tasks: [],
  },
});

// —— Empty must not overwrite ——
add({
  scenario: "empty_fields_no_overwrite",
  tags: ["fields", "empty_no_overwrite"],
  subject: "订单状态摘要（无金额）｜250-9001001-1001001",
  from: "auto-confirm@amazon.co.jp",
  bodyText: "注文番号: 250-9001001-1001001\n状态更新：运输中\n金额：\n币种：",
  expected: {
    classification: "order",
    action: "create_or_update_order",
    match: { result: "update", reason: "exact_merge_key" },
    extract: {
      platform: "Amazon.co.jp",
      orderNo: "250-9001001-1001001",
      mergeKey: "Amazon.co.jp｜250-9001001-1001001",
      amount: null,
      currency: null,
      statusHint: "运输中",
      preserveExisting: ["amount", "currency"],
    },
    review: null,
    tasks: [],
  },
});

// —— Buy&Ship consolidation ——
add({
  scenario: "buyship_inbound",
  tags: ["buyship", "consolidation", "inbound", "missing_keys"],
  subject: "货件已到达海外仓库｜TBA9001002001",
  from: "notify@buyandship.example",
  bodyText:
    "运单号 TBA9001002001\n仓库: 美国波特兰（免税）\n请在 30 天内完成申报，否则视为弃件。",
  expected: {
    classification: "consolidation",
    action: "upsert_package",
    match: { result: "review", reason: "missing_keys" },
    extract: {
      platform: "Buy&Ship",
      orderNo: null,
      carrier: "Buy&Ship",
      trackingNo: "TBA9001002001",
      warehouse: "Portland US",
      statusHint: "待取件",
      anomalyFlags: ["declare_required"],
    },
    review: {
      reason: "missing_keys",
      note: "无购物平台订单号，入库包裹进核实或按运单建包裹",
    },
    tasks: [
      {
        type: "customs",
        title: "完成 Buy&Ship 申报",
        dueInDays: 30,
        source: "rule",
      },
    ],
  },
});

add({
  scenario: "buyship_ready_consolidate",
  tags: ["buyship", "consolidation", "deadline"],
  subject: "货件可进行集运操作提示｜TBA9001002001",
  from: "notify@buyandship.example",
  bodyText:
    "运单 TBA9001002001 已到达香港仓库（分拣中心）。免费存放 30 天，超期 ¥8/天。",
  expected: {
    classification: "consolidation",
    action: "update_events",
    match: { result: "review", reason: "missing_keys" },
    extract: {
      platform: "Buy&Ship",
      carrier: "Buy&Ship",
      trackingNo: "TBA9001002001",
      statusHint: "待取件",
      anomalyFlags: ["storage_deadline"],
    },
    review: {
      reason: "missing_keys",
      note: "无订单号；若库中已有唯一运单可走 tracking_fallback → update",
    },
    tasks: [
      {
        type: "reminder",
        title: "集运前确认存仓期限",
        dueInDays: 25,
        source: "rule",
      },
    ],
  },
});

add({
  scenario: "buyship_outbound",
  tags: ["buyship", "consolidation", "outbound"],
  subject: "转运货件已打包待出库｜CN-90077",
  from: "notify@buyandship.example",
  bodyText:
    "集运单 CN-90077\n入库包裹: TBA9001002001, TBA9001002002\n出库快递: EMS\n出库运单: EX000900001HK\n费用: CNY 85",
  expected: {
    classification: "consolidation",
    action: "create_consolidation",
    match: { result: "create", reason: "no_match" },
    extract: {
      forwarder: "Buy&Ship",
      consolidationNo: "CN-90077",
      inboundTrackingNos: ["TBA9001002001", "TBA9001002002"],
      outboundCarrier: "EMS",
      outboundTrackingNo: "EX000900001HK",
      fee: 85,
      currency: "CNY",
    },
    review: null,
    tasks: [],
  },
});

// —— MyUS / DHL ——
add({
  scenario: "myus_shipped",
  tags: ["myus", "shipment"],
  subject: "Your MyUS package SH-9005716 has shipped",
  from: "noreply@myus.example",
  bodyText:
    "Package: SH-9005716\nCarrier: DHL\nTracking: 2769001941\nDeclared value: USD 183.60",
  expected: {
    classification: "shipment",
    action: "create_or_update_order",
    match: { result: "create", reason: "no_match" },
    extract: {
      platform: "MyUS",
      orderNo: "SH-9005716",
      mergeKey: "MyUS｜SH-9005716",
      carrier: "DHL",
      trackingNo: "2769001941",
      currency: "USD",
      amount: 183.6,
      statusHint: "运输中",
    },
    review: null,
    tasks: [],
  },
});

add({
  scenario: "myus_delivered",
  tags: ["myus", "tracking", "delivered"],
  subject: "DHL Delivered 2769001941",
  from: "noreply@dhl.example",
  bodyText:
    "Tracking 2769001941 delivered at destination hub.\nReference SH-9005716.",
  expected: {
    classification: "tracking",
    action: "update_events",
    match: { result: "update", reason: "exact_merge_key" },
    extract: {
      platform: "MyUS",
      orderNo: "SH-9005716",
      mergeKey: "MyUS｜SH-9005716",
      carrier: "DHL",
      trackingNo: "2769001941",
      statusHint: "已签收",
    },
    review: null,
    orderStatusAfter: "已签收",
    tasks: [],
  },
});

// —— Amazon.com ——
add({
  scenario: "amzus_order",
  tags: ["amazon.com", "order"],
  subject: "Your Amazon.com order 112-9001002-2002002",
  from: "auto-confirm@amazon.com",
  bodyText:
    "Order #112-9001002-2002002\nItem: Fitness Tracker\nTotal: USD 219.99",
  expected: {
    classification: "order",
    action: "create_or_update_order",
    match: { result: "create", reason: "no_match" },
    extract: {
      platform: "Amazon.com",
      orderNo: "112-9001002-2002002",
      mergeKey: "Amazon.com｜112-9001002-2002002",
      currency: "USD",
      amount: 219.99,
      items: [{ name: "Fitness Tracker", quantity: 1 }],
      statusHint: "待发货",
    },
    review: null,
    tasks: [],
  },
});

add({
  scenario: "amzus_shipped_no_order_in_body",
  tags: ["amazon.com", "shipment", "review", "missing_keys"],
  subject: "Shipped 1 item: Fitness Technology",
  from: "shipment-tracking@amazon.com",
  bodyText: "Your package has shipped via UPS. Tracking: 1Z999AA10123456784",
  expected: {
    classification: "shipment",
    action: "review",
    match: { result: "review", reason: "missing_keys" },
    extract: {
      platform: "Amazon.com",
      orderNo: null,
      carrier: "UPS",
      trackingNo: "1Z999AA10123456784",
    },
    review: {
      reason: "missing_keys",
      note: "主题无订单号，正文无订单号 → 核实队列",
    },
    tasks: [{ type: "review", title: "确认发货邮件关联订单", source: "rule" }],
  },
});

// —— 唯品会 invoice ——
add({
  scenario: "vip_invoice",
  tags: ["vip", "payment", "review"],
  subject: "您的唯品会订单26109001001888电子发票已开具",
  from: "invoice@vip.example",
  bodyText: "订单号 26109001001888 电子发票已开具，发票号码 269900000000111222",
  expected: {
    classification: "payment",
    action: "review",
    match: { result: "create", reason: "no_match" },
    extract: {
      platform: "唯品会",
      orderNo: "26109001001888",
      mergeKey: "唯品会｜26109001001888",
      statusHint: "待核实",
    },
    review: {
      reason: "extract_incomplete",
      note: "仅发票，无物流与商品明细，可建订单但标待核实",
    },
    tasks: [],
  },
});

// —— Target cancel ——
add({
  scenario: "target_cancel",
  tags: ["target", "cancel"],
  subject: "Your Target order 102009900799318 was canceled",
  from: "orders@target.example",
  bodyText:
    "Order 102009900799318 could not be fulfilled and was canceled. You were not charged.",
  expected: {
    classification: "order",
    action: "create_or_update_order",
    match: { result: "create", reason: "no_match" },
    extract: {
      platform: "Target",
      orderNo: "102009900799318",
      mergeKey: "Target｜102009900799318",
      statusHint: "已取消",
      items: null,
      amount: null,
    },
    review: {
      reason: "extract_incomplete",
      note: "商品名/金额缺失 → 可建单但进核实提示",
    },
    tasks: [],
  },
});

// —— iHerb ——
add({
  scenario: "iherb_delivered",
  tags: ["iherb", "tracking", "delivered"],
  subject: "订单 #8000090187 已送达",
  from: "orders@iherb.example",
  bodyText: "订单 #8000090187 已由顺丰送达。发货方式 順豐快遞 PCR。",
  expected: {
    classification: "tracking",
    action: "create_or_update_order",
    match: { result: "create", reason: "no_match" },
    extract: {
      platform: "iHerb",
      orderNo: "8000090187",
      mergeKey: "iHerb｜8000090187",
      carrier: "顺丰快递",
      statusHint: "已签收",
    },
    review: null,
    orderStatusAfter: "已签收",
    tasks: [],
  },
});

// —— Yamato without order no ——
add({
  scenario: "yamato_delivery_notice",
  tags: ["yamato", "tracking", "review", "missing_keys"],
  subject: "本日、お荷物をお届けいたします",
  from: "service@kuronekoyamato.example",
  bodyText: "伝票番号 4433-9000-4131\nサービス: 宅急便\n本日お届け予定です。",
  expected: {
    classification: "tracking",
    action: "review",
    match: { result: "review", reason: "missing_keys" },
    extract: {
      carrier: "ヤマト運輸",
      trackingNo: "4433-9000-4131",
      statusHint: "待取件",
    },
    review: { reason: "missing_keys", note: "仅运单，无平台订单号" },
    tasks: [{ type: "pickup", title: "当日派送取件提醒", source: "rule" }],
  },
});

// —— Google Store ——
add({
  scenario: "google_store_delivered",
  tags: ["google_store", "tracking", "delivered"],
  subject: "配達完了のお知らせ｜GS.7300-9004-3433",
  from: "noreply@store.google.example",
  bodyText:
    "注文番号 GS.7300-9004-3433\n追跡番号 664393900444\n配達完了",
  expected: {
    classification: "tracking",
    action: "create_or_update_order",
    match: { result: "create", reason: "no_match" },
    extract: {
      platform: "Google Store",
      orderNo: "GS.7300-9004-3433",
      mergeKey: "Google Store｜GS.7300-9004-3433",
      carrier: "Yamato",
      trackingNo: "664393900444",
      statusHint: "已签收",
    },
    review: null,
    tasks: [],
  },
});

// —— Apple digital ——
add({
  scenario: "apple_digital",
  tags: ["apple", "digital", "non_physical"],
  subject: "Your Apple Gift Card order W1849006261",
  from: "order_status@apple.example",
  bodyText:
    "Order W1849006261 — Items to Be Emailed. No physical shipment.",
  expected: {
    classification: "order",
    action: "create_or_update_order",
    match: { result: "create", reason: "no_match" },
    extract: {
      platform: "Apple Store",
      orderNo: "W1849006261",
      mergeKey: "Apple Store｜W1849006261",
      statusHint: "已签收",
      anomalyFlags: ["digital_goods"],
    },
    review: null,
    tasks: [],
  },
});

// —— Bank digest = payment / non logistics for packages ——
add({
  scenario: "cmb_daily_digest",
  tags: ["bank", "payment", "non_logistics"],
  subject: "每日信用管家",
  from: "credit@cmb.example",
  bodyText:
    "消费明细日期 2026/10/31；USD 47.89 消费 MYUS.COM\nCNY -1548.00 退货 唯品会",
  expected: {
    classification: "payment",
    action: "noop_or_payment_ledger",
    match: { result: "review", reason: "missing_keys" },
    extract: {
      platform: null,
      orderNo: null,
      payments: [
        { merchant: "MYUS.COM", amount: 47.89, currency: "USD" },
        { merchant: "唯品会", amount: -1548, currency: "CNY" },
      ],
    },
    review: {
      reason: "payment_digest",
      note: "银行摘要不自动合并物流订单；可后续对账进核实",
    },
    tasks: [],
  },
});

// —— Marketing non-logistics ——
add({
  scenario: "promo_newsletter",
  tags: ["non_logistics", "marketing"],
  subject: "会员日促销｜全场优惠券待领取",
  from: "marketing@shop.example",
  bodyText: "本周会员日大促，点击领取优惠券。unsubscribe here.",
  expected: {
    classification: "non_logistics",
    action: "ignore",
    match: { result: "review", reason: "missing_keys" },
    extract: null,
    review: null,
    tasks: [],
  },
});

// —— Ambiguous duplicate merge keys ——
add({
  scenario: "ambiguous_duplicate_orders",
  tags: ["match", "ambiguous", "review"],
  subject: "订单更新｜Amazon.co.jp｜250-9002002-2002002",
  from: "auto-confirm@amazon.co.jp",
  bodyText: "注文番号: 250-9002002-2002002\n状态: 运输中",
  expected: {
    classification: "order",
    action: "review",
    match: {
      result: "review",
      reason: "ambiguous_duplicates",
      candidateIds: ["ord-dup-a", "ord-dup-b"],
    },
    extract: {
      platform: "Amazon.co.jp",
      orderNo: "250-9002002-2002002",
      mergeKey: "Amazon.co.jp｜250-9002002-2002002",
    },
    review: {
      reason: "ambiguous_duplicates",
      note: "库中已有多条相同 merge_key → 待核实，不自动合并",
    },
    tasks: [{ type: "review", title: "处理重复订单合并键", source: "rule" }],
  },
});

// —— Multi-account same platform ——
add({
  scenario: "multi_account_merge_key",
  tags: ["account", "merge_key"],
  subject: "Order confirmation 112-9003003-3003003 (account B)",
  from: "auto-confirm@amazon.com",
  bodyText:
    "Account: buyer-b@example.com\nOrder #112-9003003-3003003\nTotal USD 59.00",
  expected: {
    classification: "order",
    action: "create_or_update_order",
    match: { result: "create", reason: "no_match" },
    extract: {
      platform: "Amazon.com",
      orderNo: "112-9003003-3003003",
      accountKey: "buyer-b",
      mergeKey: "Amazon.com｜112-9003003-3003003｜buyer-b",
      currency: "USD",
      amount: 59,
      statusHint: "待发货",
    },
    review: null,
    tasks: [],
  },
});

// —— Hume Health ——
add({
  scenario: "hume_shipped",
  tags: ["hume", "shipment"],
  subject: "Your Hume Band order SHHUME#1000001 has shipped",
  from: "orders@hume.example",
  bodyText:
    "Order SHHUME#1000001\nSF tracking SF0200919006933\nETA 2026-10-29 to 2026-10-31",
  expected: {
    classification: "shipment",
    action: "create_or_update_order",
    match: { result: "create", reason: "no_match" },
    extract: {
      platform: "Hume Health",
      orderNo: "SHHUME#1000001",
      mergeKey: "Hume Health｜SHHUME#1000001",
      carrier: "顺丰",
      trackingNo: "SF0200919006933",
      statusHint: "运输中",
    },
    review: null,
    tasks: [],
  },
});

add({
  scenario: "hume_overdue_watch",
  tags: ["hume", "anomaly", "deadline"],
  subject: "Delivery window passed｜SHHUME#1000001",
  from: "orders@hume.example",
  bodyText:
    "Order SHHUME#1000001 expected by 2026-10-31 but no delivery confirmation yet.",
  expected: {
    classification: "action_required",
    action: "create_task",
    match: { result: "update", reason: "exact_merge_key" },
    extract: {
      platform: "Hume Health",
      orderNo: "SHHUME#1000001",
      mergeKey: "Hume Health｜SHHUME#1000001",
      anomalyFlags: ["stale_no_update"],
    },
    review: null,
    tasks: [
      {
        type: "reminder",
        title: "长期未更新，核实物流",
        dueInDays: 0,
        source: "rule",
      },
    ],
  },
});

// —— Cross-mailbox same message content different source ——
add({
  scenario: "qq_mail_same_order",
  tags: ["qq_mail", "dedupe", "source"],
  source: "qq_mail",
  subject: "Amazon.co.jp ご注文の確認（注文番号 250-9001001-1001001）",
  from: "auto-confirm@amazon.co.jp",
  bodyText: "注文番号: 250-9001001-1001001\n合計: JPY 44000",
  expected: {
    classification: "order",
    action: "create_or_update_order",
    match: { result: "update", reason: "exact_merge_key" },
    dedupe: {
      alreadyProcessed: false,
      note: "不同 source 的 external_id 不去重；按 merge_key 更新",
    },
    extract: {
      platform: "Amazon.co.jp",
      orderNo: "250-9001001-1001001",
      mergeKey: "Amazon.co.jp｜250-9001001-1001001",
    },
    review: null,
    tasks: [],
  },
});

// —— Refund while in transit ——
add({
  scenario: "amzjp_tax_refund",
  tags: ["amazon.co.jp", "payment", "no_status_overwrite"],
  subject: "退款通知｜Acme 进口税费退回",
  from: "payments@amazon.co.jp",
  bodyText:
    "注文番号: 250-9001001-1001001\n退款 JPY 1106（预收进口税费）\n订单物流状态不变。",
  expected: {
    classification: "payment",
    action: "append_event_only",
    match: { result: "update", reason: "exact_merge_key" },
    extract: {
      platform: "Amazon.co.jp",
      orderNo: "250-9001001-1001001",
      mergeKey: "Amazon.co.jp｜250-9001001-1001001",
      preserveStatus: true,
      statusHint: null,
    },
    review: null,
    tasks: [],
  },
});

// —— Cancel ——
add({
  scenario: "amzjp_cancel",
  tags: ["amazon.co.jp", "cancel"],
  subject: "商品已取消：注文 250-9004004-4004004",
  from: "auto-confirm@amazon.co.jp",
  bodyText: "注文番号: 250-9004004-4004004\n订单已取消，未收费。",
  expected: {
    classification: "order",
    action: "create_or_update_order",
    match: { result: "create", reason: "no_match" },
    extract: {
      platform: "Amazon.co.jp",
      orderNo: "250-9004004-4004004",
      mergeKey: "Amazon.co.jp｜250-9004004-4004004",
      statusHint: "已取消",
    },
    review: null,
    tasks: [],
  },
});

// —— Pickup ——
add({
  scenario: "pickup_locker",
  tags: ["pickup", "action_required"],
  subject: "包裹已到达驿站，请取件｜SF0200919006933",
  from: "notify@sf-express.example",
  bodyText:
    "运单 SF0200919006933 已到达驿站，请在 3 天内取件。关联订单 SHHUME#1000001。",
  expected: {
    classification: "action_required",
    action: "create_task",
    match: { result: "update", reason: "exact_merge_key" },
    extract: {
      platform: "Hume Health",
      orderNo: "SHHUME#1000001",
      mergeKey: "Hume Health｜SHHUME#1000001",
      carrier: "顺丰",
      trackingNo: "SF0200919006933",
      statusHint: "待取件",
    },
    review: null,
    tasks: [
      { type: "pickup", title: "驿站取件", dueInDays: 3, source: "rule" },
    ],
  },
});

// —— Multi-order one package (conservative review) ——
add({
  scenario: "multi_order_one_package",
  tags: ["match", "multi_order", "review"],
  subject: "合单发货通知｜UPS 1Z999BB20999999999",
  from: "ship@merchant.example",
  bodyText:
    "本包裹包含订单 A-1001 与 B-2002。承运商 UPS，运单 1Z999BB20999999999。",
  expected: {
    classification: "shipment",
    action: "review",
    match: { result: "review", reason: "missing_keys" },
    extract: {
      carrier: "UPS",
      trackingNo: "1Z999BB20999999999",
      relatedOrderHints: ["A-1001", "B-2002"],
    },
    review: {
      reason: "multi_order_package",
      note: "一票多单需人工确认关联，不自动合并",
    },
    tasks: [{ type: "review", title: "确认一票多单关联", source: "rule" }],
  },
});

// —— User confirmed lock ——
add({
  scenario: "user_confirmed_lock",
  tags: ["audit", "user_confirmed"],
  subject: "自动轨迹试图回退状态｜2769001941",
  from: "track@dhl.example",
  bodyText:
    "Tracking 2769001941\n事件时间 2026-11-05T08:00:00+08:00\n摘要: 运输中（自动源错误回退）\nReference SH-9005716",
  expected: {
    classification: "tracking",
    action: "noop_user_confirmed",
    match: { result: "update", reason: "exact_merge_key" },
    extract: {
      platform: "MyUS",
      orderNo: "SH-9005716",
      mergeKey: "MyUS｜SH-9005716",
      event: {
        occurredAt: "2026-11-05T08:00:00+08:00",
        summary: "运输中（自动源错误回退）",
      },
      existingUserConfirmed: true,
      canAutoOverwrite: false,
    },
    review: null,
    tasks: [],
  },
});

// —— Quantity unknown ——
add({
  scenario: "quantity_unknown_review",
  tags: ["status", "review", "partial_sign"],
  subject: "签收确认（包裹数未知）｜250-9005005-5005005",
  from: "shipment-tracking@amazon.co.jp",
  bodyText:
    "注文番号: 250-9005005-5005005\nESECMJ1090005001 配達完了\n商家未声明总票数。",
  expected: {
    classification: "tracking",
    action: "update_events",
    match: { result: "update", reason: "exact_merge_key" },
    extract: {
      platform: "Amazon.co.jp",
      orderNo: "250-9005005-5005005",
      mergeKey: "Amazon.co.jp｜250-9005005-5005005",
      deliveredTrackingNos: ["ESECMJ1090005001"],
      packageTotalUnknown: true,
    },
    review: {
      reason: "quantity_unknown",
      note: "已知包裹已签收但总数未知 → 提示待核实",
    },
    orderStatusAfter: "待核实",
    tasks: [{ type: "review", title: "确认是否还有未到包裹", source: "rule" }],
  },
});

// —— Fill remaining to 50 with varied platforms / edge cases ——
const fillers = [
  {
    scenario: "amzjp_ship_single",
    tags: ["amazon.co.jp", "shipment"],
    subject: "発送のお知らせ｜250-9006006-6006006",
    body: "注文番号: 250-9006006-6006006\n追跡番号: ESECMJ1090006001\nECMS",
    platform: "Amazon.co.jp",
    orderNo: "250-9006006-6006006",
    classification: "shipment",
    statusHint: "运输中",
    carrier: "ECMS",
    trackingNo: "ESECMJ1090006001",
  },
  {
    scenario: "amzus_delivered",
    tags: ["amazon.com", "tracking", "delivered"],
    subject: "Delivered: order 112-9007007-7007007",
    body: "Order #112-9007007-7007007 delivered. Tracking 1Z999CC30123456789",
    platform: "Amazon.com",
    orderNo: "112-9007007-7007007",
    classification: "tracking",
    statusHint: "已签收",
    carrier: "UPS",
    trackingNo: "1Z999CC30123456789",
  },
  {
    scenario: "vip_shipped",
    tags: ["vip", "shipment"],
    subject: "唯品会订单26109002002888已发货",
    body: "订单号 26109002002888 已发货，承运商 圆通，运单 YT9000000001",
    platform: "唯品会",
    orderNo: "26109002002888",
    classification: "shipment",
    statusHint: "运输中",
    carrier: "圆通",
    trackingNo: "YT9000000001",
  },
  {
    scenario: "buyship_second_inbound",
    tags: ["buyship", "consolidation"],
    subject: "货件已到达海外仓库｜TBA9001002002",
    body: "运单号 TBA9001002002 已入库美国波特兰。请申报。",
    platform: "Buy&Ship",
    orderNo: null,
    classification: "consolidation",
    statusHint: "待取件",
    carrier: "Buy&Ship",
    trackingNo: "TBA9001002002",
    review: true,
  },
  {
    scenario: "spam_ads",
    tags: ["non_logistics"],
    subject: "限时优惠券｜今日截止",
    body: "点击领取优惠券，退订 unsubscribe",
    platform: null,
    orderNo: null,
    classification: "non_logistics",
    ignore: true,
  },
  {
    scenario: "sf_in_transit",
    tags: ["tracking"],
    subject: "顺丰运单 SF0200919006933 运输中",
    body: "运单 SF0200919006933 正在派送途中。订单 SHHUME#1000001",
    platform: "Hume Health",
    orderNo: "SHHUME#1000001",
    classification: "tracking",
    statusHint: "运输中",
    carrier: "顺丰",
    trackingNo: "SF0200919006933",
  },
  {
    scenario: "iherb_shipped",
    tags: ["iherb", "shipment"],
    subject: "订单更新 #8000090187",
    body: "订单 #8000090187 已发货，顺丰快递。",
    platform: "iHerb",
    orderNo: "8000090187",
    classification: "shipment",
    statusHint: "运输中",
    carrier: "顺丰快递",
  },
  {
    scenario: "google_shipped",
    tags: ["google_store", "shipment"],
    subject: "出荷完了｜GS.7300-9004-3433",
    body: "注文 GS.7300-9004-3433 が出荷されました。追跡 664393900444",
    platform: "Google Store",
    orderNo: "GS.7300-9004-3433",
    classification: "shipment",
    statusHint: "运输中",
    carrier: "Yamato",
    trackingNo: "664393900444",
  },
  {
    scenario: "manual_note_mail",
    tags: ["manual", "review"],
    subject: "Fwd: 手写单号备注",
    body: "同事转发：追踪号好像是 DHL 2769001941，不确定订单号。",
    platform: null,
    orderNo: null,
    classification: "tracking",
    carrier: "DHL",
    trackingNo: "2769001941",
    review: true,
  },
  {
    scenario: "amzjp_payment_failed",
    tags: ["amazon.co.jp", "action_required", "payment"],
    subject: "付款被拒｜250-9008008-8008008",
    body: "注文番号: 250-9008008-8008008\n付款被拒，请在 2 小时内修改支付方式。",
    platform: "Amazon.co.jp",
    orderNo: "250-9008008-8008008",
    classification: "action_required",
    statusHint: "待发货",
    task: { type: "payment", title: "修改支付方式", dueInDays: 0 },
  },
];

for (const f of fillers) {
  if (defs.length >= 50) break;
  const mergeKey =
    f.platform && f.orderNo ? `${f.platform}｜${f.orderNo}` : null;
  add({
    scenario: f.scenario,
    tags: f.tags,
    subject: f.subject,
    from: "noreply@synthetic.example",
    bodyText: f.body,
    expected: {
      classification: f.classification,
      action: f.ignore
        ? "ignore"
        : f.review
          ? "review"
          : f.task
            ? "create_task"
            : "create_or_update_order",
      match: f.review
        ? { result: "review", reason: "missing_keys" }
        : mergeKey
          ? {
              result: "create",
              reason: "no_match",
            }
          : { result: "review", reason: "missing_keys" },
      extract: f.ignore
        ? null
        : {
            platform: f.platform,
            orderNo: f.orderNo,
            mergeKey,
            carrier: f.carrier ?? null,
            trackingNo: f.trackingNo ?? null,
            statusHint: f.statusHint ?? null,
          },
      review: f.review
        ? { reason: "missing_keys", note: "信息不完整，进核实" }
        : null,
      tasks: f.task ? [{ ...f.task, source: "rule" }] : [],
    },
  });
}

// Pad to exactly 50 with simple Amazon order confirmations if needed
let pad = 1;
while (defs.length < 50) {
  const orderNo = `250-9099${String(pad).padStart(3, "0")}-9099${String(pad).padStart(3, "0")}`;
  add({
    scenario: `amzjp_pad_${pad}`,
    tags: ["amazon.co.jp", "order", "pad"],
    subject: `ご注文の確認 ${orderNo}`,
    from: "auto-confirm@amazon.co.jp",
    bodyText: `注文番号: ${orderNo}\n商品: Pad Item ${pad}\n合計: JPY ${1000 + pad}`,
    expected: {
      classification: "order",
      action: "create_or_update_order",
      match: { result: "create", reason: "no_match" },
      extract: {
        platform: "Amazon.co.jp",
        orderNo,
        mergeKey: `Amazon.co.jp｜${orderNo}`,
        currency: "JPY",
        amount: 1000 + pad,
        statusHint: "待发货",
      },
      review: null,
      tasks: [],
    },
  });
  pad += 1;
}

if (defs.length !== 50) {
  console.error(`Expected 50 samples, got ${defs.length}`);
  process.exit(1);
}

const manifest = {
  version: 1,
  generatedAt: new Date().toISOString(),
  timezone: "Asia/Shanghai",
  count: defs.length,
  note: "全部为脱敏合成样本，不含真实邮箱原文、真人或真实运单对应关系。",
  requiredCoverage: [
    "split",
    "consolidation",
    "dedupe",
    "old_event",
    "non_logistics",
    "partial_sign",
    "ambiguous",
    "missing_keys",
    "user_confirmed",
    "payment",
  ],
  samples: defs.map((d) => ({
    id: d.id,
    scenario: d.scenario,
    tags: d.tags,
    email: `emails/${d.id}.json`,
    expected: `expected/${d.id}.expected.json`,
  })),
};

for (const d of defs) {
  const email = {
    id: d.id,
    scenario: d.scenario,
    tags: d.tags,
    source: d.source,
    externalId: d.externalId,
    receivedAt: d.receivedAt,
    subject: d.subject,
    from: d.from,
    bodyText: d.bodyText,
    desensitized: true,
  };
  writeFileSync(join(emailsDir, `${d.id}.json`), JSON.stringify(email, null, 2) + "\n");
  writeFileSync(
    join(expectedDir, `${d.id}.expected.json`),
    JSON.stringify({ id: d.id, scenario: d.scenario, ...d.expected }, null, 2) +
      "\n",
  );
}

writeFileSync(join(root, "samples", "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

const tagCounts = {};
for (const d of defs) {
  for (const t of d.tags) tagCounts[t] = (tagCounts[t] || 0) + 1;
}
console.log(`Wrote ${defs.length} samples`);
console.log("Tag counts:", tagCounts);
