/**
 * 大台账上量后台有多快：启动补读、打开各页、收 300 封信、合并 50 组重复单、内存。
 *   npx tsx scripts/perf/ledger-bench.ts <ledger-seed.ts 造的数据目录的副本>
 * 会写库，每次都用新的副本。最后一行是 JSON，好比较两个版本。旧版没有的功能记 null。
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { closeDb, getDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { dispatch } from "../../server/http/router.ts";
import { ROUTES } from "../../server/routes/index.ts";

process.env.PGLITE_DATA_DIR = process.argv[2];
process.env.FX_REFRESH = "0";
const load = async (f: string): Promise<any> => import(`../../server/services/${f}.ts`).catch(() => ({}));
const out: Record<string, number | null> = {};
const ms = async (name: string, run: (() => Promise<unknown>) | null) => {
  if (!run) return void (out[name] = null);
  const t = performance.now();
  const r = await run();
  out[name] = Math.round(performance.now() - t);
  return r;
};

// 启动：和 server/index.ts 一样的几件事，这里一件一件做，好分开计时
async function boot(tag: string) {
  const db = await getDb();
  await ms(`${tag}｜升级数据库`, () => applyMigrations(db));
  const [amounts, arrivals, sweep] = [await load("mailIngest/amounts"), await load("mailIngest/arrivals"), await load("mailIngest/reviewSweep")];
  console.error(tag, await ms(`${tag}｜补价格`, amounts.backfillMailAmounts && (() => amounts.backfillMailAmounts(db))));
  console.error(tag, await ms(`${tag}｜补到货日`, () => arrivals.backfillMailArrivals(db)));
  console.error(tag, await ms(`${tag}｜核实队列`, () => sweep.settleReviews(db)));
  return db;
}
await boot("第一次启动");
await closeDb();
const db = await boot("第二次启动");

const server = createServer((req, res) => {
  const url = new URL(req.url!, "http://127.0.0.1");
  void dispatch(ROUTES, { req, res, url, path: url.pathname, db }).then((hit) => hit || res.writeHead(404).end(), (err) => res.writeHead(500).end(String(err)));
});
server.keepAliveTimeout = 0; // 收信要几十秒，别把闲着的连接断了
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const get = async (path: string, body?: unknown) => {
  const res = await fetch(B + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const data = (await res.json()) as any;
  if (!res.ok) throw Object.assign(new Error(`${path} ${res.status} ${data.message}`), { status: res.status });
  return data;
};
const has = async (path: string) => fetch(B + path).then(async (r) => (await r.arrayBuffer(), r.ok));

const PAGES: Record<string, string[]> = {
  主界面: ["/api/orders?view=board", "/api/board/today", "/api/stock?status=instock&page=1&size=10", "/api/review-items?status=open", "/api/tasks?status=open", "/api/forwarding"],
  清单: ["/api/orders?view=board", "/api/forwarding", "/api/stock/order-costs", "/api/tags", "/api/categories"],
  库存总表: ["/api/stock?status=instock&page=1", "/api/sales-channels"],
  重复的订单: ["/api/orders/duplicates"],
  统一写法: ["/api/tidy/names"],
};
const note = () => get("/api/tasks", { title: `DEMO ${Date.now()}` });
async function pages(tag: string) {
  for (const [name, urls] of Object.entries(PAGES)) {
    const run = tag && !urls.some((u) => /duplicates|tidy/.test(u)) ? urls : (await has(urls[0]!)) ? urls : null;
    // 随便写一笔，前面算好的都作废，才是真的第一次
    await note();
    for (const n of ["第一次", "第二次"]) await ms(`${tag}｜${name}｜${n}`, run && (() => Promise.all(run.map((u) => get(u)))));
  }
  const list = (await get("/api/orders?view=board")).orders as { id: string }[];
  await note();
  for (const n of ["第一次", "第二次"]) await ms(`${tag}｜订单详情｜${n}`, () => get(`/api/orders/${list[700]!.id}`));
}
await pages("打开");

// 收信：确认、发货、签收混着，30 封是同号有两张单的，15 封是只有单号的快递信
const { upsertSourceRecord } = await load("mailIngest/sourceStore");
const { processSourceRecord } = await load("mailIngest/process");
const { settleReviews } = await load("mailIngest/reviewSweep");
const FILL = "DEMO この行は長さを実際のメールに近づけるための文章です。 This line only makes the mail as long as a real one.\n".repeat(22);
const orderNo = (i: number) => `250-${String(1000000 + i)}-${String(7000000 + i)}`;
const site = (i: number) => (["Amazon.co.jp", "Amazon.co.jp", "Amazon.co.jp", "Amazon.com", "Amazon.de"] as const)[i % 6]!;
type Mail = { subject: string; sender: string; rawText: string };
const letter = (i: number, step: number, box: string): Mail => {
  const p = site(i);
  const cur = p === "Amazon.com" ? "USD" : p === "Amazon.de" ? "EUR" : "JPY";
  return {
    subject: `${["ご注文の確認", "発送のお知らせ", "配達完了のお知らせ"][step]}｜${orderNo(i)}`, sender: `auto-confirm@${p.toLowerCase()}`,
    rawText: `${p}\n注文番号: ${orderNo(i)}\n${step ? `${step === 1 ? "発送" : "配達完了"}\n追跡番号: ${box}\n配送業者: 京东\nお届け予定日: 2026年12月29日\n` : ""}* DEMO 新到的杯子 ${i}\n数量: 1\n2,000 ${cur}\n合計: ${cur} 2000\n${FILL}`,
  };
};
const boxOf = (i: number) => `JD93${String(i * 2).padStart(8, "0")}`;
const mails: Mail[] = [];
/** 从 from 起数 n 个亚马逊的单（每 6 单有 1 单是别的店） */
const amazon = (from: number, n: number) => Array.from({ length: n * 2 }, (_, k) => from + k).filter((i) => i % 6 < 5).slice(0, n);
for (const i of amazon(5000, 45)) for (const step of [0, 1, 2]) mails.push(letter(i, step, boxOf(i)));
for (const i of amazon(600, 40)) for (const step of [0, 1, 2]) mails.push(letter(i, step, boxOf(i)));
for (const [k, i] of amazon(60, 30).entries()) mails.push(letter(i, k % 3, boxOf(i)));
for (let k = 0; k < 15; k++) mails.push({ subject: `快递派送通知 ${boxOf(1500 + k)}`, sender: "notice@carrier.example", rawText: `您的包裹正在派送\n运单号: ${boxOf(1500 + k)}\n预计送达: 2026-12-29\n${FILL}` });
const each: number[] = [];
const actions: Record<string, number> = {};
await ms("收信｜300 封总时间", async () => {
  for (const [i, m] of mails.entries()) {
    const t = performance.now();
    const r = await upsertSourceRecord(db, { source: "qq_mail", externalId: `new-${i}`, receivedAt: new Date(Date.UTC(2026, 11, 20, 0, i)), ...m });
    const done = await processSourceRecord(db, r.record.id);
    each.push(performance.now() - t);
    const what = done.ok ? done.action : `失败 ${done.message}`;
    actions[what] = (actions[what] ?? 0) + 1;
  }
  await settleReviews(db);
});
each.sort((a, b) => a - b);
out["收信｜每封中间值"] = Math.round(each[each.length >> 1]!);
out["收信｜最慢一封"] = Math.round(each.at(-1)!);
console.error(mails.length, "封", actions);
await pages("收信后");

// 合并 50 组：一组接一组，同时每 100 毫秒打开一次订单详情，看要等多久
const wait = async (path: string, until: () => boolean) => {
  const seen: number[] = [];
  while (!until()) {
    const t = performance.now();
    await get(path);
    seen.push(performance.now() - t);
    await new Promise((r) => setTimeout(r, 100));
  }
  return seen.sort((a, b) => a - b);
};
const canMerge = await has("/api/orders/duplicates");
let merging = true;
const other = (await get("/api/orders?view=board")).orders[800].id as string;
const groups = canMerge ? ((await get("/api/orders/duplicates")).groups as { orders: { id: string; recommended: boolean }[] }[]).slice(0, 50) : [];
let refused = 0;
let longest = 0;
const probe = canMerge ? wait(`/api/orders/${other}`, () => !merging) : null;
await ms("合并｜50 组总时间", canMerge ? async () => {
  for (const g of groups) {
    const keep = g.orders.find((o) => o.recommended)!;
    const t = performance.now();
    await get("/api/orders/merge", { keepId: keep.id, dropIds: g.orders.filter((o) => o !== keep).map((o) => o.id) }).catch((err) => { refused++; console.error(err.message); });
    longest = Math.max(longest, performance.now() - t);
  }
} : null);
merging = false;
const seen = probe ? await probe : null;
out["合并｜最慢一组"] = canMerge ? Math.round(longest) : null;
out["合并｜期间开详情中间值"] = seen ? Math.round(seen[seen.length >> 1]!) : null;
out["合并｜期间开详情最久"] = seen ? Math.round(seen.at(-1)!) : null;
if (canMerge) console.error(`合并 ${groups.length} 组，没合成 ${refused} 组，期间开详情 ${seen!.length} 次`);
out["内存 MB"] = Math.round(process.memoryUsage().rss / 1048576);
server.close();
server.closeAllConnections();
await closeDb();
console.log(JSON.stringify(out));
process.exit(0);
