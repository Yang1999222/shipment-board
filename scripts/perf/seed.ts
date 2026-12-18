/**
 * Seed a PGlite data dir with synthetic orders for stress tests.
 *   node --experimental-transform-types --no-warnings scripts/perf/seed.ts <dataDir> [orders=2000]
 * Deterministic (fixed RNG seed). Never point it at your real data/ dir.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "../../server/db/schema.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { createOrder, appendPackageEvent, linkPackage } from "../../server/services/orders.ts";
import { createReviewItem } from "../../server/services/reviewItems.ts";
import { createTask } from "../../server/services/tasks.ts";
import type { AppDb } from "../../server/db/client.ts";

const dir = process.argv[2];
const N = Number(process.argv[3] || 2000);
const client = new PGlite(dir);
await client.waitReady;
const db = drizzle({ client, schema }) as unknown as AppDb;
await applyMigrations(db);

const platforms = ["Amazon.co.jp", "Amazon.com", "Mercari", "楽天市場", "Yahoo!ショッピング", "ZOZOTOWN", "淘宝"];
const stages = ["pending_ship", "in_transit", "in_transit", "at_warehouse", "awaiting_pickup", "delivered", "delivered", "delivered"] as const;
const carriers = ["YAMATO", "SAGAWA", "JP", "UPS", "DHL", "SF"];
const items = ["ELECOM 鼠标", "无印良品 收纳盒", "Switch 手柄", "保温杯", "PS5 硬盘", "护手霜套装", "书 · 设计手册", "相机镜头盖"];
let r = 42;
const rnd = () => ((r = (r * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
const t0 = Date.now();
const base = Date.parse("2026-09-01T00:00:00Z");
for (let i = 0; i < N; i++) {
  const stage = pick(stages);
  const res: any = await createOrder(db, {
    platform: pick(platforms),
    orderNo: `PERF-${String(i).padStart(5, "0")}`,
    orderedAt: new Date(base + i * 3_600_000).toISOString(),
    amount: Math.floor(rnd() * 20000) + 500,
    currency: "JPY",
    items: Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ({ name: pick(items), quantity: 1 + Math.floor(rnd() * 2) })),
    package: { carrier: pick(carriers), trackingNo: `TRK${100000000 + i}`, stage },
    actor: "perf",
  });
  const order = res.order || res;
  const pkgs: string[] = (order.packages || []).map((p: any) => p.id);
  if (rnd() < 0.2) {
    const l: any = await linkPackage(db, order.id, { carrier: pick(carriers), trackingNo: `TRK2-${i}`, stage: pick(stages) } as any);
    const pid = l?.id; if (pid) pkgs.push(pid);
  }
  for (const pid of pkgs) {
    const n = Math.floor(rnd() * 8);
    for (let k = 0; k < n; k++) {
      await appendPackageEvent(db, pid, { occurredAt: new Date(base + i * 3_600_000 + k * 7_200_000).toISOString(), summary: pick(["已揽收", "运输中", "到达转运中心", "派送中", "已签收"]) });
    }
  }
  if (i % 10 === 0) await createReviewItem(db, { reason: "extract_fail", proposed: { platform: pick(platforms), notes: pick(items) }, actor: "perf" });
  if (i % 13 === 0) await createTask(db, { type: "manual", title: `跟进 PERF-${i}`, actor: "perf" });
  if (i % 250 === 0) console.error(i, Date.now() - t0, "ms");
}
const c = await client.query<{ t: string; n: number }>(`select 'orders' t, count(*)::int n from orders union all select 'packages', count(*) from packages union all select 'events', count(*) from events union all select 'review', count(*) from review_items union all select 'tasks', count(*) from tasks`);
console.log(c.rows);
await client.close();
