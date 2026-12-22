/**
 * v3.1 销售渠道（需求 R2.14）：名字、手续费率、有没有商家编码、导入表格的列对应、顺序、停用。
 * 不做删除：卖出记录引用着渠道，删了以前的账就对不上了；不用的停用就行。
 */
import { asc, eq } from "drizzle-orm";
import type { SalesChannelView } from "../../../shared/contracts/stock.ts";
import { IMPORT_FIELDS, isImportField, isPrivateHeader } from "../../../shared/domain/salesImport.ts";
import { nameKey } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, salesChannels } from "../../db/schema.ts";
import { pgErrorCode } from "../../http/errors.ts";
import { currentActor } from "../../identity.ts";
import { isUuid } from "../trash.ts";

export type ChannelFail = { ok: false; status: number; code: string; message: string; field?: string };
export type ChannelOk = { ok: true; channel: SalesChannelView };
type Row = typeof salesChannels.$inferSelect;
type Patch = Partial<Pick<Row, "name" | "nameKey" | "defaultFeeRate" | "hasSkuField" | "importMapping" | "disabled">>;

export const CHANNEL_MAX = 30;
export const CHANNEL_NAME_MAX = 20;
const fail = (status: number, code: string, message: string, field?: string): ChannelFail => ({ ok: false, status, code, message, field });

/** numeric(6,3) 读出来是 "0.600"，显示成 "0.6"。 */
const rateText = (v: string | null) => (v == null ? null : String(Number(v)));
const viewOf = (r: Row): SalesChannelView => ({ id: r.id, name: r.name, feeRate: rateText(r.defaultFeeRate), hasSkuField: r.hasSkuField, importMapping: r.importMapping, disabled: r.disabled });
const ordered = (db: AppDb) => db.select().from(salesChannels).orderBy(asc(salesChannels.sort), asc(salesChannels.createdAt), asc(salesChannels.id));

export async function listChannels(db: AppDb): Promise<SalesChannelView[]> {
  return (await ordered(db)).map(viewOf);
}

/** 逐项检查；没给的字段不动。 */
function readPatch(body: Record<string, unknown>): Patch | ChannelFail {
  const p: Patch = {};
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim() : "";
    if (!name) return fail(400, "invalid_field", "请填写渠道名", "name");
    if ([...name].length > CHANNEL_NAME_MAX) return fail(400, "invalid_field", `渠道名最多 ${CHANNEL_NAME_MAX} 个字`, "name");
    p.name = name;
    p.nameKey = nameKey(name);
  }
  if (body.feeRate !== undefined) {
    const s = String(body.feeRate ?? "").normalize("NFKC").replace(/[%\s]/g, "");
    if (s && (!/^\d{1,3}(\.\d{1,3})?$/.test(s) || Number(s) > 100)) return fail(400, "invalid_field", "手续费率要是 0 到 100 的数字，最多 3 位小数（0.6 就是 0.6%）", "feeRate");
    p.defaultFeeRate = s ? String(Number(s)) : null;
  }
  for (const k of ["hasSkuField", "disabled"] as const) {
    if (body[k] === undefined) continue;
    if (typeof body[k] !== "boolean") return fail(400, "invalid_field", "这一项要是「是」或「否」", k);
    p[k] = body[k];
  }
  if (body.importMapping !== undefined) {
    const m = body.importMapping;
    if (!m || typeof m !== "object" || Array.isArray(m)) return fail(400, "invalid_field", "列对应的格式不对", "importMapping");
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(m)) {
      if (!isImportField(k) || typeof v !== "string" || v.length > 60) return fail(400, "invalid_field", "列对应的格式不对", "importMapping");
      if (isPrivateHeader(v)) return fail(400, "private_column", `「${v}」是买家资料，不能导入`, "importMapping");
      clean[k] = v.trim();
    }
    const used = Object.values(clean).filter(Boolean);
    if (new Set(used).size !== used.length) return fail(400, "invalid_field", "同一列不能对应两项", "importMapping");
    p.importMapping = clean;
  }
  return p;
}

const label = (k: string, v: unknown): string => {
  if (k === "name") return `改名「${String(v)}」`;
  if (k === "defaultFeeRate") return v == null ? "手续费率清空" : `手续费率 ${String(v)}%`;
  if (k === "hasSkuField") return v ? "有商家编码" : "没有商家编码";
  if (k === "disabled") return v ? "停用" : "启用";
  if (k === "importMapping") return `列对应 ${IMPORT_FIELDS.filter((f) => (v as Record<string, string>)[f.key]).length} 列`;
  return "调整顺序";
};
const audit = (db: AppDb, action: string, row: Row, summary: string, diff: unknown) =>
  db.insert(auditLogs).values({ actor: currentActor(), action, objectType: "sales_channel", objectId: row.id, summary, diff });

/** 名字重复由唯一索引兜底：两个人同时加同一个名字时，后一个走到这里。 */
async function guardName<T>(name: string, run: () => Promise<T>): Promise<T | ChannelFail> {
  try {
    return await run();
  } catch (err) {
    if (pgErrorCode(err) === "23505") return fail(409, "duplicate", `已经有「${name}」这个渠道了`, "name");
    throw err;
  }
}

export async function createChannel(db: AppDb, body: Record<string, unknown>): Promise<ChannelOk | ChannelFail> {
  const p = readPatch({ ...body, name: body.name ?? "" });
  if ("ok" in p) return p;
  return guardName(p.name!, () =>
    db.transaction(async (t) => {
      const tx = t as unknown as AppDb;
      const all = await ordered(tx);
      if (all.length >= CHANNEL_MAX) return fail(400, "too_many", `最多 ${CHANNEL_MAX} 个渠道`);
      if (all.some((c) => c.nameKey === p.nameKey)) return fail(409, "duplicate", `已经有「${p.name}」这个渠道了`, "name");
      const [row] = await tx.insert(salesChannels).values({ ...p, name: p.name!, nameKey: p.nameKey!, sort: Math.max(0, ...all.map((c) => c.sort)) + 1 }).returning();
      await audit(tx, "sales_channel.create", row!, `新建渠道「${row!.name}」`, { after: viewOf(row!) });
      return { ok: true as const, channel: viewOf(row!) };
    }),
  );
}

/** 改哪项传哪项；position 是在列表里的第几个（从 0 起），用来调顺序。 */
export async function patchChannel(db: AppDb, id: string, body: Record<string, unknown>): Promise<ChannelOk | ChannelFail> {
  const p = readPatch(body);
  if ("ok" in p) return p;
  const position = body.position;
  if (position !== undefined && !(Number.isInteger(position) && (position as number) >= 0 && (position as number) < CHANNEL_MAX)) return fail(400, "invalid_field", "顺序不对", "position");
  return guardName(p.name ?? "", () =>
    db.transaction(async (t) => {
      const tx = t as unknown as AppDb;
      const all = await ordered(tx);
      const cur = isUuid(id) ? all.find((c) => c.id === id) : undefined;
      if (!cur) return fail(404, "not_found", "没有这个渠道");
      if (p.nameKey && all.some((c) => c.id !== id && c.nameKey === p.nameKey)) return fail(409, "duplicate", `已经有「${p.name}」这个渠道了`, "name");
      const before = { ...cur, defaultFeeRate: rateText(cur.defaultFeeRate) } as Record<string, unknown>;
      const changed = Object.entries(p).filter(([k, v]) => k !== "nameKey" && JSON.stringify(before[k]) !== JSON.stringify(v));
      const bits = changed.map(([k, v]) => label(k, v));
      if (changed.length) await tx.update(salesChannels).set(p).where(eq(salesChannels.id, id));
      const from = all.indexOf(cur);
      const to = position === undefined ? from : Math.min(position as number, all.length - 1);
      if (to !== from) {
        all.splice(to, 0, ...all.splice(from, 1));
        for (const [i, c] of all.entries()) if (c.sort !== i + 1) await tx.update(salesChannels).set({ sort: i + 1 }).where(eq(salesChannels.id, c.id));
        bits.push(label("position", to));
      }
      const [row] = await tx.select().from(salesChannels).where(eq(salesChannels.id, id));
      if (bits.length) {
        await audit(tx, "sales_channel.update", row!, `渠道「${cur.name}」：${bits.join("、")}`, {
          before: Object.fromEntries(changed.map(([k]) => [k, before[k]])), after: Object.fromEntries(changed), ...(to !== from ? { position: { from, to } } : {}),
        });
      }
      return { ok: true as const, channel: viewOf(row!) };
    }),
  );
}
