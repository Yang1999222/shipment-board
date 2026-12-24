/**
 * 编造一份大台账给 ledger-bench.ts 用：2000 单、3000 个包裹、3000 封旧信（都没补读过金额和到货日）。
 *   npx tsx scripts/perf/ledger-seed.ts <空的数据目录>
 * 每次造出来都一样。要用**旧版**的代码造，新版打开时才会真的跑升级和补读。不要对着真的 data/ 跑。
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as s from "../../server/db/schema.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import type { AppDb } from "../../server/db/client.ts";

const dir = process.argv[2];
if (!dir || existsSync(dir)) throw new Error("给一个还不存在的数据目录");
const client = new PGlite(dir);
await client.waitReady;
const db = drizzle({ client, schema: s }) as unknown as AppDb;
await applyMigrations(db);

const uid = (k: string) => createHash("md5").update(k).digest("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
const BASE = Date.UTC(2026, 0, 5);
const at = (i: number, hours = 0) => new Date(BASE + i * 4 * 3_600_000 + hours * 3_600_000);
const NAMES = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光", "DEMO 无线鼠标 静音款", "DEMO 相机镜头盖 58mm", "DEMO 护手霜套装 三支", "DEMO 收纳盒 大号", "DEMO 机械键盘 87 键", "DEMO 旅行插座 多国通用"];
const SHOPS = [["Amazon.co.jp", "JPY"], ["Amazon.co.jp", "JPY"], ["Amazon.co.jp", "JPY"], ["Amazon.com", "USD"], ["Amazon.de", "EUR"], ["Mercari", "JPY"]] as const;
export const orderNo = (i: number) => `250-${String(1000000 + i)}-${String(7000000 + i)}`;
const FILL = "DEMO この行は長さを実際のメールに近づけるための文章です。 This line only makes the mail as long as a real one.\n".repeat(22);
const N = 2000;
/** 最后这么多张和最前面的同号，只是单号写法不同 */
const TWINS = 120;

const rows = Array.from({ length: N }, (_, i) => {
  const twin = i >= N - TWINS ? i - (N - TWINS) : null;
  const [platform, currency] = twin === null ? SHOPS[i % SHOPS.length]! : SHOPS[twin % SHOPS.length]!;
  const no = orderNo(twin ?? i);
  return { i, twin, platform, currency, no, id: uid(`o${i}`), name: NAMES[i % NAMES.length]!, total: currency === "JPY" ? 1000 + i : 20 + (i % 300), done: i < 1500 };
});
const put = async <T extends object>(table: any, list: T[]) => {
  for (let i = 0; i < list.length; i += 250) await db.insert(table).values(list.slice(i, i + 250) as any);
};
await put(s.orders, rows.map((r) => ({
  id: r.id, platform: r.platform, orderNo: r.twin === null ? r.no : `订单编号 ${r.no}`, mergeKey: r.twin === null ? `${r.platform}｜${r.no}` : `${r.platform}｜订单编号 ${r.no}`,
  orderedAt: at(r.i), createdAt: at(r.i, 1), updatedAt: at(r.i, 1), currency: r.currency, amount: r.i % 7 ? String(r.total) : null, status: r.done ? "已签收" : "运输中",
})));
await put(s.orderItems, rows.flatMap((r) => [{ id: uid(`i${r.i}`), orderId: r.id, name: r.name, quantity: 1 }, ...(r.i % 3 ? [] : [{ id: uid(`j${r.i}`), orderId: r.id, name: NAMES[(r.i + 3) % NAMES.length]!, quantity: 2 }])]));

const boxes = rows.flatMap((r) => (r.i % 2 ? [0] : [0, 1]).map((k) => ({ r, id: uid(`p${r.i}-${k}`), no: `JD93${String(r.i * 2 + k).padStart(8, "0")}` })));
await put(s.packages, boxes.map((b) => ({ id: b.id, carrier: "京东", trackingNo: b.no, carrierTrackingKey: `京东｜${b.no}`, stage: b.r.done ? "delivered" : "in_transit", createdAt: at(b.r.i, 2) })));
await put(s.orderPackages, boxes.map((b) => ({ orderId: b.r.id, packageId: b.id, createdAt: at(b.r.i, 2) })));
await put(s.packageLegs, boxes.filter((_, i) => i % 10 === 0).flatMap((b) => [{ packageId: b.id, seq: 1, carrier: "DEMO", trackingNo: `OLD${b.no}`, stage: "delivered", closedAt: at(b.r.i, 40) }, { packageId: b.id, seq: 2, carrier: "京东", trackingNo: b.no, stage: "in_transit" }]));
await put(s.events, boxes.flatMap((b) => ["已揽收", "运输中", "到达转运中心"].map((summary, k) => ({ objectType: "package", objectId: b.id, occurredAt: at(b.r.i, 10 + k * 12), summary }))));
await put(s.auditLogs, rows.flatMap((r) => ["order.create", "order.patch", "order.remark", "order.tags"].map((action, k) => ({ actor: k ? "user" : r.i % 2 ? "mail_job" : "user", action, objectType: "order", objectId: r.id, summary: `DEMO ${action}`, createdAt: at(r.i, 1 + k) }))));
await put(s.fxRates, Array.from({ length: 400 }, (_, d) => ({ day: new Date(BASE + d * 86_400_000).toISOString().slice(0, 10), source: "demo", rates: { CNY: "7.1", USD: "1", JPY: "150", EUR: "0.9" }, fetchedAt: at(0) })));

/** 1..3000：九成能对上单，一成是没单号的快递信（进了核实队列） */
const mails = Array.from({ length: 3000 }, (_, m) => {
  const r = rows[(m * 7) % (N - TWINS)]!;
  const kind = m % 10 === 9 ? "carrier" : m % 2 ? "shipped" : "ordered";
  const money = `* ${r.name}\n数量: 1\n${r.total} ${r.currency}\n合計: ${r.currency} ${r.total}\n`;
  const box = `JD93${String(m % 20 === 9 ? r.i * 2 : 90_000_000 + m).padStart(8, "0")}`;
  const id = uid(`m${m}`);
  return {
    id, kind, box, source: "qq_mail", externalId: `old-${m}`, dedupeKey: `qq_mail:old-${m}`, receivedAt: at(r.i, m % 2 ? 30 : 3), classification: kind === "ordered" ? "order" : "logistics", processStatus: "processed",
    sender: kind === "carrier" ? "notice@carrier.example" : `auto-confirm@${r.platform.toLowerCase().includes("amazon") ? r.platform.toLowerCase() : "shop.example"}`,
    subject: kind === "ordered" ? `ご注文の確認｜${r.no}` : kind === "shipped" ? `発送のお知らせ｜${r.no}` : `快递派送通知 ${box}`,
    rawText: kind === "carrier" ? `您的包裹正在运输\n运单号: ${box}\n预计送达: 2026-12-28\n${FILL}` : `${r.platform}\n注文番号: ${r.no}\n${kind === "shipped" ? "発送\nお届け予定日: 2026年12月28日\n" : ""}${money}${FILL}`,
    processResult: kind === "carrier" ? { action: "review_enqueued", reviewItemId: uid(`r${m}`), reason: "missing_keys" } : { action: "order_updated", orderId: r.id },
  };
});
await put(s.sourceRecords, mails.map(({ kind: _k, box: _b, ...m }) => m));
await put(s.reviewItems, mails.filter((m) => m.kind === "carrier").map((m) => ({ id: m.processResult.reviewItemId, reason: "missing_keys", sourceRecordId: m.id, candidates: [], proposed: { platform: "邮件导入", expectedDeliveryDate: "2026-12-28", package: { carrier: "京东", trackingNo: m.box, stage: "in_transit" } } })));
await client.exec("analyze");
console.log(`${rows.length} 单、${boxes.length} 个包裹、${mails.length} 封旧信`);
await client.close();
