/**
 * 邮件金额、转运费这几个界面的演示数据，全部是编的。测试和演示库共用：
 *
 *   const db = drizzle(pg, { schema }); await applyMigrations(db); await seedMoneyDemo(db);
 *
 * 只放原始数据，不替它补价格：看板启动时会自己补（backfillMailAmounts）。
 */
import type { AppDb } from "../../server/db/client.ts";
import { auditLogs, consolidationPackages, consolidations, costEntries, orderItems, orderPackages, orders, packages, sourceRecords } from "../../server/db/schema.ts";

const AMAZON_JP = "auto-confirm@amazon.co.jp";
const SHIPPED_JP = "shipment-tracking@amazon.co.jp";
const FORWARDER = "Buy&Ship <notify@buyandship.example>";
const no = (n: number) => `250-000000${n}-000000${n}`;

/** 转运商「已发出」信的账单版式；以前存下的这类信没有发件人，只有正文里有网址 */
export const forwarderBill = (parcels: string[], total: number, paid = total) => `运单编号 1000001 货件 (实重/收费重) ${parcels.map((p) => `${p} (1.2lb)`).join("\n")}
送货地点 演示收件人 , 演示地址 快递 EMS 货物追踪编号
EX000900001HK 总收费重量 3磅
(派送重量: 3 磅) 收费 應付費用 (RMB): 3
转运费用: 首两磅RMB ¥50、续重每磅RMB ¥20
总收费重量: 3
总转运费用: ${total}
支付方式: 支付宝
付款总数: ${paid} 备注
https://www.buyandship.cn/demo`;

export async function seedMoneyDemo(db: AppDb) {
  let n = 0;
  const at = (day: number) => new Date(Date.UTC(2026, 11, day, 4, n++));
  const order = async (platform: string, orderNo: string, items: [string, number][], tracks: string[], paid?: [string, string]) => {
    const [o] = await db.insert(orders).values({ platform, orderNo, status: "运输中", orderedAt: at(8), amount: paid?.[0], currency: paid?.[1] }).returning();
    await db.insert(orderItems).values(items.map(([name, quantity]) => ({ orderId: o!.id, name, quantity })));
    await db.insert(auditLogs).values({ actor: "mail_job", action: "order.create", objectType: "order", objectId: o!.id, summary: "演示：邮件自动建单" });
    const parcels: string[] = [];
    for (const trackingNo of tracks) {
      const [p] = await db.insert(packages).values({ carrier: "Amazon", trackingNo, stage: "in_transit" }).returning();
      await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
      parcels.push(p!.id);
    }
    return { id: o!.id, parcels };
  };
  const mail = async (day: number, subject: string, sender: string | null, rawText: string, orderId?: string) => {
    const key = `money-demo-${n}`;
    await db.insert(sourceRecords).values({ source: "qq_mail", externalId: key, dedupeKey: key, receivedAt: at(day), subject, sender, rawText, classification: "order", processStatus: "processed", processResult: { action: "order_updated", ...(orderId ? { orderId } : {}) } });
  };

  // 一、能自动填价格的单
  const auto = await order("Amazon.co.jp", no(1), [["DEMO 保温杯 480ml", 1]], ["DEMO10000001"]);
  await mail(9, "已发货：“DEMO 保温杯 480ml”", SHIPPED_JP, `订单编号 ${no(1)}\n* DEMO 保温杯 480ml\n数量: 1 1234 JPY\n总价 1234 JPY`);

  // 二、金额认不准的信：补价格窗口里点一下填上
  const unsure = [
    await order("Amazon.de", no(2), [["DEMO Kopfhörer mit sehr langem Produktnamen für die Zeilenprüfung", 1]], ["DEMO10000002"]),
    await order("Amazon.co.jp", no(3), [["DEMO 旅行枕 充气款", 2]], ["DEMO10000003", "DEMO10000004"]),
    await order("Amazon.com", no(4), [["DEMO Lamp", 1]], []),
  ];
  await mail(9, "Your Amazon.de order of DEMO", "auto-confirm@amazon.de", `Order # ${no(2)}\nGrand subtotal €40.00\nImport fees deposit: €5.90`);
  await mail(9, "已发货：“DEMO 旅行枕”", SHIPPED_JP, `订单编号 ${no(3)}\n* DEMO 旅行枕 充气款\n数量: 1 1000 JPY\n运单号: DEMO10000003\n总价 1000 JPY`);
  await mail(10, "已发货：“DEMO 旅行枕”", SHIPPED_JP, `订单编号 ${no(3)}\n* DEMO 旅行枕 充气款\n数量: 1 1700 JPY\n运单号: DEMO10000004\n总价 1700 JPY`);
  await mail(9, "Ordered: ‘DEMO Lamp’", "auto-confirm@amazon.com", `Order # ${no(4)}\nOrder Total: $50.00\nGift Card Amount: -$20.00\nGrand Total: $30.00`);
  // 信里没有、只能自己填的
  const blank = await order("Amazon.co.uk", no(5), [["DEMO 没有邮件的货", 1]], []);

  // 三、自动建的单只记了商品价：按邮件核对里「金额 4,000 → 4,608 JPY」
  const short = await order("Amazon.co.jp", no(6), [["DEMO 咖啡壶", 1]], ["DEMO10000006"], ["4000", "JPY"]);
  await mail(9, "已订购：“DEMO 咖啡壶”", AMAZON_JP, `订单编号\n${no(6)}\n\n* DEMO 咖啡壶\n  数量: 1\n  4000 JPY\n\n总价\n4608 JPY\n`, short.id);

  // 四、有转运费建议的信
  const [a, b, c, d] = [
    await order("Amazon.co.jp", no(7), [["DEMO 手环 黑色", 1]], ["DEMO20000001"], ["9800", "JPY"]),
    await order("Amazon.co.jp", no(8), [["DEMO 收纳盒", 1]], ["DEMO20000002"], ["3200", "JPY"]),
    await order("Amazon.co.jp", no(9), [["DEMO 台灯", 1]], ["DEMO20000003"], ["5200", "JPY"]),
    await order("Amazon.co.jp", "250-0000010-0000010", [["DEMO 键盘", 1]], ["DEMO20000004"], ["12800", "JPY"]),
  ];
  const [box] = await db.insert(consolidations).values({ status: "packed", forwarder: "buyandship" }).returning();
  await db.insert(consolidationPackages).values([a, b].map((o) => ({ consolidationId: box!.id, packageId: o!.parcels[0]!, role: "inbound" })));
  await db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "package", scopeId: d!.parcels[0]!, amount: "60", currency: "HKD", paidAt: at(14) });
  // 能记，默认勾上：两个包裹正好一箱
  await mail(15, "货物已準備好派送", null, forwarderBill(["DEMO20000001", "DEMO20000002"], 70));
  // 能记，默认不勾：还没付款
  await mail(16, "货件可进行集运操作提示｜DEMO20000003", FORWARDER, "运单 DEMO20000003 已到达香港仓库。超期 HK$8/天\n重量 1.2 kg\n应付金额 HK$ 56");
  // 能记，默认不勾：这里已经记过别的转运费
  await mail(17, "货物已准备好派送", FORWARDER, "入库包裹 DEMO20000004\n重量 2 磅\n运费 HK$ 72");
  // 还不能记：找不到包裹；两个数不一样
  await mail(17, "货物已准备好派送", FORWARDER, "入库包裹 DEMO29999999\n重量 5 磅\n运费 HK$ 90");
  await mail(18, "货物已準備好派送", null, forwarderBill(["DEMO20000003"], 45, 40));
  // 不该出现：广告
  await mail(18, "集运运费限时 8 折优惠", FORWARDER, "运费 HK$ 20");

  return { auto: auto.id, unsure: unsure.map((o) => o.id), blank: blank.id, short: short.id, box: box!.id, forwarded: [a, b, c, d].map((o) => o!.id) };
}
