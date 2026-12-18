/**
 * 入仓信息（v2.35.0，Stitch「我的转运 · 合箱预览」）：每个包裹的入仓重量和入仓时间。
 *
 * - 重量只能手动填（kg，0.001–999.999）。
 * - 入仓时间：手动填了用手动的；没填就用这个包裹轨迹里第一条「到仓 / 入库」记录的时间
 *   （和看板判断「已入仓」用的同一套文字规则）。
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs, events, packageInbound, packages } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { mapProviderStatusToStage } from "../../src/domain/status.ts";

export type PackageInboundView = {
  weightKg: number | null;
  inboundAt: string | null;
  /** manual = 手动填的；events = 按轨迹算的；null = 都没有 */
  inboundFrom: "manual" | "events" | null;
};

export const INBOUND_MAX_IDS = 200;
export const WEIGHT_MAX_KG = 999.999;

/** 这些包裹的入仓信息；没有任何信息的包裹也会返回（全是 null）。 */
export async function listPackageInbound(db: AppDb, ids: string[]): Promise<Record<string, PackageInboundView>> {
  const want = [...new Set(ids)].slice(0, INBOUND_MAX_IDS);
  const out: Record<string, PackageInboundView> = {};
  if (!want.length) return out;
  for (const id of want) out[id] = { weightKg: null, inboundAt: null, inboundFrom: null };
  const manual = await db.select().from(packageInbound).where(inArray(packageInbound.packageId, want));
  for (const r of manual) {
    const v = out[r.packageId];
    if (!v) continue;
    v.weightKg = r.weightKg == null ? null : Number(r.weightKg);
    if (r.inboundAt) {
      v.inboundAt = new Date(r.inboundAt).toISOString();
      v.inboundFrom = "manual";
    }
  }
  const needEvents = want.filter((id) => !out[id]!.inboundAt);
  if (needEvents.length) {
    const rows = await db
      .select({ objectId: events.objectId, occurredAt: events.occurredAt, summary: events.summary })
      .from(events)
      .where(and(eq(events.objectType, "package"), inArray(events.objectId, needEvents)))
      .orderBy(asc(events.occurredAt));
    for (const r of rows) {
      const v = out[r.objectId];
      if (!v || v.inboundAt) continue;
      if (mapProviderStatusToStage(r.summary) === "at_warehouse") {
        v.inboundAt = new Date(r.occurredAt).toISOString();
        v.inboundFrom = "events";
      }
    }
  }
  return out;
}

export type InboundInput = { weightKg?: unknown; inboundAt?: unknown };

type Parsed = { weightKg?: string | null; inboundAt?: Date | null };

/** Validate; undefined = leave as is, null = clear. */
export function parseInboundInput(body: InboundInput, nowMs = Date.now()): { ok: true; value: Parsed } | { ok: false; field: string; message: string } {
  const value: Parsed = {};
  if ("weightKg" in body) {
    const w = body.weightKg;
    if (w === null || w === "") value.weightKg = null;
    else {
      const n = typeof w === "number" ? w : typeof w === "string" ? Number(w.trim()) : NaN;
      if (!Number.isFinite(n) || n <= 0 || n > WEIGHT_MAX_KG) {
        return { ok: false, field: "weightKg", message: `重量要是 0–${WEIGHT_MAX_KG} 之间的数（kg）` };
      }
      value.weightKg = (Math.round(n * 1000) / 1000).toFixed(3);
    }
  }
  if ("inboundAt" in body) {
    const t = body.inboundAt;
    if (t === null || t === "") value.inboundAt = null;
    else {
      const d = typeof t === "string" ? new Date(t) : null;
      if (!d || Number.isNaN(d.getTime())) return { ok: false, field: "inboundAt", message: "入仓时间不对" };
      if (d.getTime() > nowMs + 86_400_000) return { ok: false, field: "inboundAt", message: "入仓时间不能晚于今天" };
      value.inboundAt = d;
    }
  }
  return { ok: true, value };
}

export async function setPackageInbound(
  db: AppDb,
  packageId: string,
  body: InboundInput,
): Promise<{ ok: true; inbound: PackageInboundView } | { ok: false; code: "not_found" | "invalid_field"; field?: string; message: string }> {
  const parsed = parseInboundInput(body);
  if (!parsed.ok) return { ok: false, code: "invalid_field", field: parsed.field, message: parsed.message };
  const [pkg] = await db.select({ id: packages.id }).from(packages).where(eq(packages.id, packageId));
  if (!pkg) return { ok: false, code: "not_found", message: "包裹不存在" };
  const v = parsed.value;
  const [cur] = await db.select().from(packageInbound).where(eq(packageInbound.packageId, packageId));
  const next = {
    weightKg: v.weightKg !== undefined ? v.weightKg : (cur?.weightKg ?? null),
    inboundAt: v.inboundAt !== undefined ? v.inboundAt : (cur?.inboundAt ?? null),
  };
  if (next.weightKg === null && next.inboundAt === null) {
    await db.delete(packageInbound).where(eq(packageInbound.packageId, packageId));
  } else {
    await db
      .insert(packageInbound)
      .values({ packageId, ...next, updatedAt: new Date() })
      .onConflictDoUpdate({ target: packageInbound.packageId, set: { ...next, updatedAt: new Date() } });
  }
  const bits: string[] = [];
  if (v.weightKg !== undefined) bits.push(v.weightKg === null ? "清空重量" : `重量 ${Number(v.weightKg)} kg`);
  if (v.inboundAt !== undefined) bits.push(v.inboundAt === null ? "入仓时间改回按轨迹" : `入仓时间 ${v.inboundAt.toISOString().slice(0, 10)}`);
  await db.insert(auditLogs).values({
    actor: currentActor(),
    action: "package.inbound_set",
    objectType: "package",
    objectId: packageId,
    summary: `入仓信息：${bits.join("，") || "没有改动"}`,
    diff: { weightKg: v.weightKg, inboundAt: v.inboundAt?.toISOString() ?? v.inboundAt },
  });
  const view = (await listPackageInbound(db, [packageId]))[packageId]!;
  return { ok: true, inbound: view };
}
