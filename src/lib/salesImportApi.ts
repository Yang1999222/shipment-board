/**
 * v3.1 卖出表格导入的浏览器端：读文件、预览、提交、找手选的件。
 *
 * 买家资料（姓名、电话、地址、旺旺名…）在 readSalesFile 里就整列丢掉了，之后的内存里、页面上、
 * 发给服务器的内容里都没有；发出去的只有用户对应上的那几列。
 */
import type { ImportAction, ImportCommitBody, ImportPreview, ImportRow, StockPage, StockUnitView } from "../../shared/contracts/stock.ts";
import { readSalesSheet, type ImportCommitResult, type SalesSheet } from "../../shared/domain/salesImport.ts";
import { boardFetch } from "./boardFetch.ts";
import type { SalesChannelView } from "./salesChannelsApi.ts";
import { readTableFile } from "./tableImport.ts";

export async function readSalesFile(file: File, channel: Pick<SalesChannelView, "name" | "importMapping">): Promise<SalesSheet> {
  const sheet = readSalesSheet(await readTableFile(file), channel.importMapping, channel.name);
  if (!sheet || !sheet.cells.length) throw new Error("表格是空的，或者只有表头。");
  return sheet;
}

export class ImportError extends Error {
  /** 库存变了：换上这份最新的预览 */
  preview: ImportPreview | null;
  constructor(message: string, preview: ImportPreview | null = null) {
    super(message);
    this.preview = preview;
  }
}

async function post<T extends ImportPreview>(verb: "preview" | "commit", body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await boardFetch(`/api/sales/import/${verb}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new ImportError(verb === "commit" ? "连不上看板，不确定有没有记上。再提交一次就行，记过的不会重复记。" : "连不上看板，稍后再试。");
  }
  const d = (await res.json().catch(() => ({}))) as Partial<T> & { message?: string; preview?: ImportPreview };
  if (!res.ok || !d.lines) throw new ImportError(d.message || `导入失败（HTTP ${res.status}）`, d.preview ?? null);
  return d as T;
}
export const previewSalesImport = (body: { channelId: string; rows: ImportRow[]; choices?: Record<string, string[]>; same?: Record<string, string> }) => post<ImportPreview>("preview", body);
export const commitSalesImport = (body: ImportCommitBody) => post<ImportCommitResult>("commit", body);

/* ---------------- 手选件 ---------------- */

export type PickUnit = Pick<StockUnitView, "id" | "name" | "sku"> & Partial<Pick<StockUnitView, "seq" | "of" | "orderNo" | "listPrice" | "place">>;
/** 找可以卖的件。页面默认用 loadListedUnits，要换别的来源就传一个同样的函数。 */
export type UnitLoader = (q: { q: string; /** 连没上架的也找 */ unlisted: boolean }) => Promise<{ units: PickUnit[]; total: number }>;

export const loadListedUnits: UnitLoader = async ({ q, unlisted }) => {
  const res = await boardFetch(`/api/stock?${new URLSearchParams({ status: unlisted ? "instock" : "listed", size: "30", q })}`, { cache: "no-store" });
  const d = (await res.json().catch(() => ({}))) as Partial<StockPage> & { message?: string };
  if (!res.ok || !d.units) throw new Error(d.message || `HTTP ${res.status}`);
  return { units: d.units.filter((u) => !u.surplus), total: d.total ?? d.units.length };
};

export type Picks = Readonly<Record<string, PickUnit[]>>;

/** 要手选的每一笔，先放上已经按编码对上的那几件。 */
export const startPicks = (p: ImportPreview): Picks => Object.fromEntries(p.lines.filter((l) => l.action === "unmatched").map((l) => [l.externalOrderNo, l.units]));

export type ReadyWork = { choices: Record<string, string[]>; /** 新记几笔 */ create: number; update: number; returns: number; /** 还没选够的 */ waiting: number };

/**
 * 点「确认」时会记哪些。预览里自动配好的件也放进 choices：看到的是哪件就记哪件，
 * 提交前被别处卖掉了服务端会说出来，不会悄悄换成另一件。
 */
export function readyWork(p: ImportPreview, picks: Picks, returns: ReadonlySet<string>): ReadyWork {
  const out: ReadyWork = { choices: {}, create: 0, update: 0, returns: 0, waiting: 0 };
  for (const l of p.lines) {
    if (l.action === "update") out.update++;
    else if (l.action === "confirm_return" && returns.has(l.externalOrderNo)) out.returns++;
    else if (l.action === "create" || l.action === "unmatched") {
      const units = l.action === "create" ? l.units : (picks[l.externalOrderNo] ?? []);
      if (l.action === "unmatched" && units.length < l.need + l.units.length) {
        out.waiting++;
        continue;
      }
      out.choices[l.externalOrderNo] = units.map((u) => u.id);
      out.create++;
    }
  }
  return out;
}

/** 已经被这张表里别的订单占住的件，手选时不再列出来。 */
export function usedUnits(p: ImportPreview, picks: Picks): Set<string> {
  return new Set([...p.lines.filter((l) => l.action === "create").flatMap((l) => l.units), ...Object.values(picks).flat()].map((u) => u.id));
}

export const ACTION_LABEL: Record<ImportAction, string> = { create: "新增", update: "更新", unmatched: "要手选", confirm_same: "可能记过了", confirm_return: "要确认退货", skip: "跳过", invalid: "无效" };

/** 导入完给用户看的几句话。 */
export function resultText(r: ImportCommitResult): string[] {
  const c = r.counts;
  const wait = c.confirm_return - r.returned;
  return [
    c.create || c.update || r.returned ? `新记 ${c.create} 笔，更新 ${c.update} 笔${r.returned ? `，记成退货 ${r.returned} 笔` : ""}。` : "没有要记的，都已经是最新。",
    ...(c.unmatched ? [`${c.unmatched} 笔没选是哪件，没有记。以后再导一次同一份表格就能接着选。`] : []),
    ...(c.confirm_same ? [`${c.confirm_same} 笔可能已经手动记过，还没确认是不是同一笔，没有记。再导一次同一份表格就能接着选。`] : []),
    ...(wait ? [`${wait} 笔退款还没确认货有没有收到，没有改。`] : []),
    ...(c.invalid ? [`${c.invalid} 笔有问题没有记，原因在预览里写着。`] : []),
    ...(c.skip ? [`${c.skip} 笔跳过：没有变化，或者没付款、已关闭。`] : []),
  ];
}
