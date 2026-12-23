/**
 * v3.1 卖出表格导入（需求 R2.6、§7.2、复审 A8）：预览和提交。
 *
 * 每一笔怎么记由 shared/domain/salesImport.ts 算，提交时用最新的库存重新算一遍，不看浏览器的结论；
 * 写库只调 sales.ts。一次导入在一个事务里，全部成功或者一笔都不写。
 *
 * 同一份文件同时提交两次：排队一个一个来，后一个看到的已经是「记过了」，变成更新或跳过。
 */
import { eq, sql } from "drizzle-orm";
import type { ImportPreview, ImportRow } from "../../../shared/contracts/stock.ts";
import {
  cleanCell, MAX_IMPORT_CELL, MAX_SALE_UNITS, MAX_SALES_IMPORT_ROWS, planSalesImport, readOrderNo, shanghaiDayOf, toPreview, type ImportCommitResult, type PlannedLine, type SeenMoney,
} from "../../../shared/domain/salesImport.ts";
import type { SaleStatus } from "../../../shared/domain/costing.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, salesChannels, salesImportBatches } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { loadStock, type SaleRow } from "../stock/view.ts";
import { isUuid } from "../trash.ts";
import { cancelSale, createSale, patchSale, realizeSale, returnSale, shipSale, type SaleFail, type SaleOk } from "./sales.ts";

/** preview：库存和预览时不一样了，带上最新的预览给页面换上。 */
export type ImportFail = { ok: false; status: number; code: string; message: string; preview?: ImportPreview };
type Channel = typeof salesChannels.$inferSelect;
type Request = { channel: Channel; rows: ImportRow[]; choices: Map<string, string[]>; returns: Set<string>; same: Map<string, string>; fileName: string | null };

const fail = (status: number, code: string, message: string): ImportFail => ({ ok: false, status, code, message });
const TEXT_FIELDS = ["externalOrderNo", "price", "sku", "title", "platformFee", "status", "soldAt", "quantity"] as const;
const FIELD_NAME: Record<(typeof TEXT_FIELDS)[number], string> = { externalOrderNo: "订单号", price: "成交价", sku: "商家编码", title: "商品名", platformFee: "手续费", status: "订单状态", soldAt: "成交时间", quantity: "数量" };

/** 只取约定的几个字段，别的一概丢掉：就算有人把买家资料一起送来，也不会往下走。 */
async function readRequest(db: AppDb, body: Record<string, unknown>): Promise<Request | ImportFail> {
  const [channel] = isUuid(body.channelId) ? await db.select().from(salesChannels).where(eq(salesChannels.id, body.channelId)) : [];
  if (!channel) return fail(400, "invalid_channel", "请选择渠道");
  if (channel.disabled) return fail(400, "channel_disabled", `渠道「${channel.name}」已经停用，先到设置里启用`);
  if (!Array.isArray(body.rows) || !body.rows.length) return fail(400, "empty", "表格里没有可以导入的行");
  if (body.rows.length > MAX_SALES_IMPORT_ROWS) return fail(400, "too_many", `一次最多导入 ${MAX_SALES_IMPORT_ROWS} 行，这份有 ${body.rows.length} 行。导出时把时间段选短一些，分几次导`);
  const rows: ImportRow[] = [];
  for (const [i, raw] of body.rows.entries()) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const row = Number.isInteger(o.row) && (o.row as number) > 0 && (o.row as number) < 10_000_000 ? (o.row as number) : i + 2;
    const clean: ImportRow = { row, externalOrderNo: "", price: "" };
    for (const f of TEXT_FIELDS) {
      const v = o[f];
      if (v == null) continue;
      if (typeof v !== "string" && typeof v !== "number") return fail(400, "invalid_field", `第 ${row} 行的${FIELD_NAME[f]}格式不对`);
      const s = String(v);
      if (s.length > MAX_IMPORT_CELL) return fail(400, "too_long", `第 ${row} 行的${FIELD_NAME[f]}太长（最多 ${MAX_IMPORT_CELL} 个字），看看是不是选错了列`);
      clean[f] = s;
    }
    rows.push(clean);
  }
  const choices = new Map<string, string[]>();
  if (body.choices != null) {
    if (typeof body.choices !== "object" || Array.isArray(body.choices)) return fail(400, "invalid_field", "手选的件格式不对");
    for (const [no, ids] of Object.entries(body.choices)) {
      if (!Array.isArray(ids) || ids.length > MAX_SALE_UNITS || !ids.every(isUuid)) return fail(400, "invalid_field", "手选的件格式不对，刷新后重选");
      if (ids.length) choices.set(no, ids);
    }
  }
  const returns = body.returns ?? [];
  if (!Array.isArray(returns) || returns.length > MAX_SALES_IMPORT_ROWS || !returns.every((r) => typeof r === "string")) return fail(400, "invalid_field", "确认退货的格式不对");
  const same = body.same ?? {};
  if (typeof same !== "object" || Array.isArray(same) || !Object.values(same).every((v) => v === "new" || isUuid(v))) return fail(400, "invalid_field", "「是不是同一笔」的格式不对，刷新后重选");
  return { channel, rows, choices, returns: new Set(returns as string[]), same: new Map(Object.entries(same as Record<string, string>)), fileName: typeof body.fileName === "string" ? cleanCell(body.fileName).slice(0, 120) || null : null };
}

/**
 * 每笔卖出上一次导入时表格上的金额。记在每批的操作记录里（diff.sales：卖出编号 → [成交价分, 手续费分, 手续费是不是按费率算的]），
 * 用来分清「表格变了」和「人在看板里改过」，不用给卖出表加列。
 */
async function lastSeen(db: AppDb, ids: string[]): Promise<Map<string, SeenMoney>> {
  if (!ids.length) return new Map();
  const res = (await db.execute(sql`SELECT DISTINCT ON (s.key) s.key AS id, s.value AS v FROM audit_logs a CROSS JOIN LATERAL jsonb_each(a.diff->'sales') s
    WHERE a.action = 'sales.import' AND s.key IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}) ORDER BY s.key, a.created_at DESC`)) as unknown as { rows: { id: string; v: [number | null, number | null, number] }[] };
  return new Map(res.rows.map((r) => [r.id, { price: r.v[0], fee: r.v[1], byRate: r.v[2] === 1 }]));
}

type Planned = { lines: PlannedLine[]; saleOf: Map<string, SaleRow> };

async function plan(db: AppDb, req: Request, now: Date): Promise<Planned> {
  const data = await loadStock(db);
  const wanted = new Set(planKeys(req.rows));
  const mine = data.sales.filter((s) => s.channelId === req.channel.id && s.externalOrderNo && wanted.has(s.externalOrderNo));
  const elsewhere = new Map(data.sales.filter((s) => s.channelId !== req.channel.id && s.externalOrderNo && wanted.has(s.externalOrderNo)).map((s) => [s.externalOrderNo!, s.channelName ?? "没选渠道"]));
  // 手动记过、没填订单号的：可能和表格里的是同一笔，先问再记
  const loose = data.sales.filter((s) => s.channelId === req.channel.id && !s.externalOrderNo && (s.status === "expected" || s.status === "realized"));
  const seen = await lastSeen(db, mine.map((s) => s.id));
  const lines = planSalesImport({
    rows: req.rows, feeRate: req.channel.defaultFeeRate, units: data.units, elsewhere, choices: req.choices, returns: req.returns, same: req.same, now: now.getTime(),
    loose: loose.map((s) => ({ id: s.id, status: s.status as SaleStatus, price: s.price, platformFee: s.platformFee, shipped: Boolean(s.shippedAt), unitIds: s.unitIds, soldDay: shanghaiDayOf(s.soldAt.getTime()) })),
    sales: mine.map((s) => ({ id: s.id, externalOrderNo: s.externalOrderNo!, status: s.status as SaleStatus, price: s.price, platformFee: s.platformFee, shipped: Boolean(s.shippedAt), unitIds: s.unitIds, seen: seen.get(s.id) ?? null })),
  });
  return { lines, saleOf: new Map([...mine, ...loose].map((s) => [s.id, s])) };
}
const planKeys = (rows: readonly ImportRow[]) => rows.map((r) => readOrderNo(r.externalOrderNo).no).filter((n): n is string => n != null);

export async function previewSalesImport(db: AppDb, body: Record<string, unknown>, now = new Date()): Promise<ImportPreview | ImportFail> {
  const req = await readRequest(db, body);
  if ("ok" in req) return req;
  return toPreview((await plan(db, req, now)).lines);
}

/** sales.ts 说这一笔不行：抛出去让整批撤回，带上是哪一笔、为什么。 */
class Refused extends Error {
  line: PlannedLine;
  constructor(line: PlannedLine, message: string) {
    super(message);
    this.line = line;
  }
}

async function apply(tx: AppDb, line: PlannedLine, req: Request, sale: SaleRow | undefined, batchId: string, now: Date): Promise<string | null> {
  const today = shanghaiDayOf(now.getTime());
  let id = line.saleId;
  // 它们失败时返回 ok: false，不抛错，不检查的话前面写的会留下来
  const must = (r: SaleOk | SaleFail) => {
    if (!r.ok) throw new Refused(line, r.message);
    id = r.id;
  };
  for (const s of line.steps) {
    if (s.kind === "create") {
      must(
        await createSale(
          tx,
          { unitIds: s.unitIds, channelId: req.channel.id, price: s.price, platformFee: s.platformFee, externalOrderNo: line.externalOrderNo, ...(s.shippedDay ? { shippedDay: s.shippedDay } : {}) },
          { source: "import", importBatchId: batchId, status: s.status, soldAt: new Date(s.soldAt), now },
        ),
      );
    } else if (s.kind === "patch") {
      // 每笔最多改一次金额，而且排在最前面，所以用读到的版本号就对
      must(await patchSale(tx, id!, { rowVersion: sale!.rowVersion, ...(s.price ? { price: s.price } : {}), ...(s.platformFee ? { platformFee: s.platformFee } : {}), ...(s.externalOrderNo ? { externalOrderNo: s.externalOrderNo } : {}) }, now));
    } else if (s.kind === "ship") {
      // 不给运费会被写成 0，把用户填过的冲掉
      must(await shipSale(tx, id!, { shippingFee: sale!.shippingFee, shippedDay: today }, now));
    } else if (s.kind === "realize") must(await realizeSale(tx, id!, now));
    else if (s.kind === "cancel") must(await cancelSale(tx, id!, now));
    else must(await returnSale(tx, id!, s.platformFee ? { platformFee: s.platformFee } : {}, now));
  }
  return id;
}

const queue = new WeakMap<object, Promise<unknown>>();

export function commitSalesImport(db: AppDb, body: Record<string, unknown>, now = new Date()): Promise<ImportCommitResult | ImportFail> {
  const run = (queue.get(db) ?? Promise.resolve()).catch(() => {}).then(() => commit(db, body, now));
  queue.set(db, run);
  return run;
}

async function commit(db: AppDb, body: Record<string, unknown>, now: Date): Promise<ImportCommitResult | ImportFail> {
  const req = await readRequest(db, body);
  if ("ok" in req) return req;
  const { lines, saleOf } = await plan(db, req, now);
  const stale = async (message: string): Promise<ImportFail> => ({
    ...fail(409, "stock_changed", `${message}。这次一笔都没有记，下面已经换成最新的预览，核对后再提交。`),
    preview: toPreview((await plan(db, req, now)).lines),
  });
  const broken = lines.filter((l) => l.choiceFailed);
  if (broken.length) return stale(`订单 ${broken[0]!.externalOrderNo}：${broken[0]!.reason}${broken.length > 1 ? `（还有 ${broken.length - 1} 笔也变了）` : ""}`);

  const actor = currentActor();
  const work = lines.filter((l) => l.steps.length);
  const created = work.filter((l) => l.action === "create").length;
  const returned = work.filter((l) => l.action === "confirm_return").length;
  const counts = { rows: req.rows.length, created, updated: work.length - created, unmatched: lines.filter((l) => l.action === "unmatched").length };
  try {
    const batchId = await db.transaction(async (t) => {
      const tx = t as unknown as AppDb;
      const [batch] = await tx.insert(salesImportBatches).values({ channelId: req.channel.id, fileName: req.fileName, ...counts, actor, committedAt: now }).returning({ id: salesImportBatches.id });
      const seen: Record<string, [number | null, number | null, number]> = {};
      for (const l of lines) {
        if (l.steps.length) l.saleId = await apply(tx, l, req, saleOf.get(l.saleId ?? ""), batch!.id, now);
        if (l.saleId && l.seen) seen[l.saleId] = [l.seen.price, l.seen.fee, l.seen.byRate ? 1 : 0];
      }
      await tx.insert(auditLogs).values({
        actor, action: "sales.import", objectType: "sales_import", objectId: batch!.id,
        summary: `导入「${req.channel.name}」卖出表格：新增 ${created} 笔，更新 ${counts.updated} 笔`, diff: { ...counts, fileName: req.fileName, sales: seen },
      });
      return batch!.id;
    });
    return { ...toPreview(lines), batchId, returned };
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    return stale(`订单 ${err.line.externalOrderNo}（表格第 ${err.line.rows.join("、")} 行）没有记上：${err.message.replace(/。$/, "")}`);
  }
}
