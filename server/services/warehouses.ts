/**
 * 转运仓库（v2.18.0，Stitch「转运仓库」「新建 / 编辑自定义仓库」）。
 *
 * 一张表放服务商仓和自定义仓：填了关联服务商就是服务商仓。仓库编码建好后不能改——
 * 包裹在哪个仓记在 package_forwarding.warehouse（文字），页面按编码或名称把包裹对到仓库上。
 * 没有删除，只有停用（停用的仓库不再出现在选仓库的下拉里）。
 */
import { asc, eq, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs, forwardingWarehouses } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { isForwarderId } from "./forwarding.ts";
import { readRate, type ShippingRate } from "../../src/domain/shippingRate.ts";

export type Warehouse = {
  id: string;
  code: string;
  name: string;
  forwarder: string | null;
  country: string;
  city: string;
  address: string;
  recipient: string;
  phone: string;
  freeDays: number;
  overdueFee: number;
  overdueCurrency: string;
  noteTemplate: string | null;
  /** v2.50.0 合箱运费计费规则；null = 没设 */
  rate: ShippingRate | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
};

export const WAREHOUSE_CURRENCIES = ["CNY", "JPY", "USD", "HKD", "EUR", "GBP", "KRW", "TWD"] as const;

/** 编码：字母数字和连字符，2–32 位，存大写。 */
const CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,31}$/;

type Row = typeof forwardingWarehouses.$inferSelect;

function toWarehouse(r: Row): Warehouse {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    forwarder: r.forwarder,
    country: r.country,
    city: r.city,
    address: r.address,
    recipient: r.recipient,
    phone: r.phone,
    freeDays: r.freeDays,
    overdueFee: Number(r.overdueFee),
    overdueCurrency: r.overdueCurrency,
    noteTemplate: r.noteTemplate,
    rate: r.rate ?? null,
    active: r.active,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export async function listWarehouses(db: AppDb): Promise<Warehouse[]> {
  const rows = await db.select().from(forwardingWarehouses).orderBy(asc(forwardingWarehouses.createdAt), asc(forwardingWarehouses.code));
  return rows.map(toWarehouse);
}

export type WarehouseError = { ok: false; status: number; code: string; message: string; field?: string };
export type WarehouseResult = { ok: true; warehouse: Warehouse } | WarehouseError;

type Fields = Omit<typeof forwardingWarehouses.$inferInsert, "id" | "createdAt" | "updatedAt">;

const bad = (field: string, message: string): WarehouseError => ({ ok: false, status: 400, code: "invalid_field", field, message });

const TEXT_FIELDS: { key: "name" | "country" | "city" | "address" | "recipient" | "phone"; label: string; max: number }[] = [
  { key: "name", label: "仓库名称", max: 60 },
  { key: "country", label: "国家或地区", max: 40 },
  { key: "city", label: "城市", max: 60 },
  { key: "address", label: "详细地址", max: 300 },
  { key: "recipient", label: "收件人", max: 60 },
  { key: "phone", label: "联系电话", max: 40 },
];

/**
 * 校验并整理输入。partial = 编辑时只改传了的字段。编码不在这里处理（新建单独校验，编辑不许改）。
 */
function readFields(body: Record<string, unknown>, partial: boolean): Partial<Fields> | WarehouseError {
  const out: Partial<Fields> = {};
  for (const f of TEXT_FIELDS) {
    if (partial && !(f.key in body)) continue;
    const v = typeof body[f.key] === "string" ? (body[f.key] as string).trim() : "";
    if (!v) return bad(f.key, `请填写${f.label}`);
    if (v.length > f.max) return bad(f.key, `${f.label}最多 ${f.max} 个字`);
    out[f.key] = v;
  }
  if (!partial || "forwarder" in body) {
    const fw = body.forwarder;
    if (fw == null || fw === "") out.forwarder = null;
    else if (isForwarderId(fw)) out.forwarder = fw;
    else return bad("forwarder", "不认识这个服务商");
  }
  if (!partial || "freeDays" in body) {
    const n = Number(body.freeDays);
    if (body.freeDays === "" || body.freeDays == null || !Number.isInteger(n) || n < 0 || n > 3650) {
      return bad("freeDays", "免费存放天数要是 0–3650 的整数");
    }
    out.freeDays = n;
  }
  if (!partial || "overdueFee" in body) {
    const n = Number(body.overdueFee);
    if (body.overdueFee === "" || body.overdueFee == null || !Number.isFinite(n) || n < 0 || n > 1_000_000) {
      return bad("overdueFee", "超期费用要是 0 或正数（不收就填 0）");
    }
    out.overdueFee = (Math.round(n * 100) / 100).toFixed(2);
  }
  if (!partial || "overdueCurrency" in body) {
    const c = typeof body.overdueCurrency === "string" && body.overdueCurrency ? body.overdueCurrency.toUpperCase() : "CNY";
    if (!(WAREHOUSE_CURRENCIES as readonly string[]).includes(c)) return bad("overdueCurrency", "不支持这个币种");
    out.overdueCurrency = c;
  }
  if (!partial || "noteTemplate" in body) {
    const t = typeof body.noteTemplate === "string" ? body.noteTemplate.trim() : "";
    if (t.length > 500) return bad("noteTemplate", "入仓备注模板最多 500 个字");
    out.noteTemplate = t || null;
  }
  if (!partial || "rate" in body) {
    const r = readRate(body.rate, WAREHOUSE_CURRENCIES);
    if ("field" in r) return bad(r.field, r.message);
    out.rate = r.rate;
  }
  if (!partial || "active" in body) {
    if (body.active != null && typeof body.active !== "boolean") return bad("active", "启用状态要是开或关");
    out.active = body.active !== false;
  }
  return out;
}

function isError(v: unknown): v is WarehouseError {
  return Boolean(v && typeof v === "object" && (v as { ok?: unknown }).ok === false);
}

async function codeTaken(db: AppDb, code: string): Promise<boolean> {
  const [hit] = await db
    .select({ id: forwardingWarehouses.id })
    .from(forwardingWarehouses)
    .where(sql`upper(${forwardingWarehouses.code}) = ${code}`);
  return Boolean(hit);
}

export async function createWarehouse(db: AppDb, body: Record<string, unknown>): Promise<WarehouseResult> {
  const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
  if (!code) return bad("code", "请填写仓库编码");
  if (!CODE_RE.test(code)) return bad("code", "仓库编码只能用字母、数字和 -，2–32 位，如 WH-NB-C01");
  const fields = readFields(body, false);
  if (isError(fields)) return fields;
  if (await codeTaken(db, code)) {
    return { ok: false, status: 409, code: "code_taken", field: "code", message: `仓库编码 ${code} 已经有了，换一个` };
  }
  const [row] = await db
    .insert(forwardingWarehouses)
    .values({ ...(fields as Fields), code })
    .returning();
  await db.insert(auditLogs).values({
    actor: currentActor(),
    action: "warehouse.create",
    objectType: "warehouse",
    objectId: row!.id,
    summary: `新建转运仓库 ${row!.name}（${code}）`,
  });
  return { ok: true, warehouse: toWarehouse(row!) };
}

export async function updateWarehouse(db: AppDb, id: string, body: Record<string, unknown>): Promise<WarehouseResult> {
  const [cur] = await db.select().from(forwardingWarehouses).where(eq(forwardingWarehouses.id, id));
  if (!cur) return { ok: false, status: 404, code: "not_found", message: "仓库不存在" };
  if ("code" in body && String(body.code ?? "").trim().toUpperCase() !== cur.code) {
    return bad("code", "仓库编码建好后不能改（包裹按编码关联）");
  }
  const fields = readFields(body, true);
  if (isError(fields)) return fields;
  const changed: Record<string, { from: unknown; to: unknown }> = {};
  for (const [k, v] of Object.entries(fields)) {
    const before = (cur as Record<string, unknown>)[k];
    const same = k === "rate" ? JSON.stringify(before ?? null) === JSON.stringify(v ?? null) : String(before ?? "") === String(v ?? "");
    if (!same) changed[k] = { from: before ?? null, to: v ?? null };
  }
  if (!Object.keys(changed).length) return { ok: true, warehouse: toWarehouse(cur) };
  const [row] = await db
    .update(forwardingWarehouses)
    .set({ ...fields, updatedAt: new Date() })
    .where(eq(forwardingWarehouses.id, id))
    .returning();
  const onlyActive = Object.keys(changed).length === 1 && "active" in changed;
  await db.insert(auditLogs).values({
    actor: currentActor(),
    action: onlyActive ? (row!.active ? "warehouse.enable" : "warehouse.disable") : "warehouse.update",
    objectType: "warehouse",
    objectId: id,
    summary: onlyActive
      ? `${row!.active ? "启用" : "停用"}转运仓库 ${row!.name}（${row!.code}）`
      : `修改转运仓库 ${row!.name}（${row!.code}）：${Object.keys(changed).join("、")}`,
    diff: changed,
  });
  return { ok: true, warehouse: toWarehouse(row!) };
}
