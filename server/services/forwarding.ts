/**
 * 我的转运（v2.9.0，Stitch「我的转运」）：每个包裹走哪家转运商、在哪个仓、国内段单号。
 *
 * 看板没有单独记「转运商」：按下面的顺序认，先认到的算数——
 *   1. 手动指定（package_forwarding）
 *   2. 合箱记录（consolidations.forwarder / warehouse）
 *   3. 文字：承运商、各段承运商、最新物流、订单平台 / 说明、来源邮件标题
 * 认不出的算「其他 / 待识别」。
 */
import { eq, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs, packageForwarding, packages } from "../db/schema.ts";
import { carrierName } from "../../shared/domain/names.ts";
import { currentActor } from "../identity.ts";

export type ForwarderId = "myus" | "buyandship" | "jchere" | "other";

export const FORWARDERS: { id: ForwarderId; name: string; re: RegExp | null }[] = [
  { id: "myus", name: "MyUS", re: /\bmy\s?us(?:\.com)?\b/i },
  { id: "buyandship", name: "Buy&Ship", re: /buy\s*(?:&|and|＆)\s*ship|buyandship|易购集运/i },
  { id: "jchere", name: "JChere", re: /jchere|日本代购网/i },
  { id: "other", name: "其他", re: null },
];

const NAME_BY_ID = new Map(FORWARDERS.map((f) => [f.id, f.name]));

export function forwarderName(id: string): string {
  return NAME_BY_ID.get(id as ForwarderId) || "其他";
}

export function isForwarderId(v: unknown): v is ForwarderId {
  return typeof v === "string" && NAME_BY_ID.has(v as ForwarderId);
}

/** 一段文字里认出的转运商；认不出 null。 */
export function detectForwarder(text: string | null | undefined): ForwarderId | null {
  if (!text) return null;
  for (const f of FORWARDERS) if (f.re?.test(text)) return f.id;
  return null;
}

export type PackageForwarding = {
  forwarder: ForwarderId;
  /** manual = 手动指定；consolidation = 合箱记录；text = 按文字认的 */
  how: "manual" | "consolidation" | "text";
  warehouse: string | null;
  /** 国内段（第 2 段起）单号 */
  domesticTrackingNo: string | null;
  domesticCarrier: string | null;
};

type Row = Record<string, unknown>;

async function rows(db: AppDb, q: ReturnType<typeof sql>): Promise<Row[]> {
  const r = (await db.execute(q)) as unknown as { rows?: Row[] } | Row[];
  return Array.isArray(r) ? r : r.rows || [];
}

/**
 * 数据库里先粗筛：可能认出转运商的文字（比 FORWARDERS 宽）。认不认、认成哪家还是 JS 里按
 * FORWARDERS 的顺序判断，这里只是不把明显不相干的包裹传回 Node。
 */
const FORWARDER_HINT = "(my[[:space:]]?us|buy[[:space:]]*(&|and|＆)[[:space:]]*ship|buyandship|易购集运|jchere|日本代购网)";
/** 邮件标题只认这几种（和以前一样）。 */
const MAIL_SUBJECT = "(my ?us|buy ?(&|and) ?ship|buyandship|jchere)";

/**
 * 所有包裹的转运信息（只列认出来的或有国内段的；没列的 = 其他 / 待识别）。
 *
 * v2.17.1：以前是 6 条整表查询，其中 3 条各把 6000 行传回 Node（PGlite 传行每条约 40–50 ms，
 * 合计 150–190 ms，每次打开我的转运 / 订单抽屉都要来一遍）。现在一条查询在库里拼好每个包裹的
 * 文字、各段信息，只把「可能有结果」的包裹传回来：手动指定、合箱、有第 2 段单号、不止一段、
 * 或文字里像是转运商。判断规则没变（tests/server/forwardingEquivalence.test.ts 对照旧实现）。
 */
/** listPackageForwarding 看的表：邮件标题里也认转运商。多读了一张就要加进来。 */
export const FORWARDING_TABLES = ["packages", "package_forwarding", "consolidation_packages", "consolidations", "order_packages", "orders", "package_legs", "events", "source_records"];

export async function listPackageForwarding(db: AppDb): Promise<Map<string, PackageForwarding>> {
  const out = new Map<string, PackageForwarding>();
  const found = await rows(
    db,
    // 只能以 SELECT 开头：写入计数（server/db/writeEpoch.ts）把别的开头都当成写，会让所有读缓存失效。
    sql`SELECT * FROM (
          SELECT p.id,
            concat_ws(E'\n', p.carrier, p.latest_summary, ot.t, lt.carriers, mt.subjects) AS text,
            lt.legs, lt.n, lt.dom,
            pf.forwarder AS m_forwarder, pf.warehouse AS m_warehouse, (pf.package_id IS NOT NULL) AS has_manual,
            cs.forwarder AS c_forwarder, cs.warehouse AS c_warehouse, (cs.package_id IS NOT NULL) AS has_consol
          FROM packages p
          LEFT JOIN package_forwarding pf ON pf.package_id = p.id
          LEFT JOIN (
            SELECT DISTINCT ON (cp.package_id) cp.package_id, c.forwarder, c.warehouse
            FROM consolidation_packages cp JOIN consolidations c ON c.id = cp.consolidation_id
            WHERE cp.role = 'inbound' AND (c.forwarder IS NOT NULL OR c.warehouse IS NOT NULL)
            ORDER BY cp.package_id, c.created_at DESC
          ) cs ON cs.package_id = p.id
          -- 每张表先按包裹分组再 hash 连接；不用 LATERAL：那样每个包裹都要把 orders 扫一遍（5000 单 6.7 s）。
          LEFT JOIN (
            SELECT op.package_id, string_agg(concat_ws(E'\n', o.platform, o.notes), E'\n') AS t
            FROM order_packages op JOIN orders o ON o.id = op.order_id
            GROUP BY op.package_id
          ) ot ON ot.package_id = p.id
          LEFT JOIN (
            SELECT l.package_id, string_agg(l.carrier, E'\n') AS carriers,
              json_agg(json_build_object('seq', l.seq, 'carrier', l.carrier, 'tracking_no', l.tracking_no, 'destination', l.destination, 'box', l.consolidation_id IS NOT NULL) ORDER BY l.seq) AS legs,
              count(*) AS n,
              bool_or(l.seq >= 2 AND coalesce(l.tracking_no, '') <> '') AS dom
            FROM package_legs l
            GROUP BY l.package_id
          ) lt ON lt.package_id = p.id
          LEFT JOIN (
            SELECT e.object_id AS package_id, string_agg(DISTINCT sr.subject, E'\n') AS subjects
            FROM events e JOIN source_records sr ON sr.id = e.source_record_id
            WHERE e.object_type = 'package' AND sr.subject ~* ${MAIL_SUBJECT}
            GROUP BY e.object_id
          ) mt ON mt.package_id = p.id
        ) base
        WHERE has_manual OR has_consol OR coalesce(dom, false) OR coalesce(n, 0) > 1 OR text ~* ${FORWARDER_HINT}`,
  );

  for (const r of found) {
    const id = String(r.id);
    const legList = ((typeof r.legs === "string" ? JSON.parse(r.legs) : r.legs) || []) as Row[];
    const first = legList[0];
    // 合箱发出的那段是跨境运输，不是国内派送
    const domestic = legList.find((l) => Number(l.seq) >= 2 && l.tracking_no && !l.box);
    let forwarder: ForwarderId | null = null;
    let how: PackageForwarding["how"] = "text";
    let warehouse: string | null = null;
    if (r.has_manual && isForwarderId(r.m_forwarder)) {
      forwarder = r.m_forwarder;
      how = "manual";
      warehouse = (r.m_warehouse as string | null) || null;
    }
    if (!forwarder && r.has_consol) {
      const fromConsol = isForwarderId(r.c_forwarder) ? r.c_forwarder : detectForwarder(r.c_forwarder as string | null);
      if (fromConsol) {
        forwarder = fromConsol;
        how = "consolidation";
      }
    }
    if (!forwarder) forwarder = detectForwarder((r.text as string | null) || "");
    if (!warehouse) warehouse = (r.has_consol ? (r.c_warehouse as string | null) : null) || (first && Number(first.seq) === 1 && legList.length > 1 ? (first.destination as string | null) : null) || null;
    if (!forwarder && !warehouse && !domestic) continue;
    out.set(id, {
      forwarder: forwarder || "other",
      how: forwarder ? how : "text",
      warehouse,
      domesticTrackingNo: domestic ? String(domestic.tracking_no) : null,
      domesticCarrier: domestic?.carrier == null ? null : carrierName(domestic.carrier as string),
    });
  }
  return out;
}

/** 手动指定转运商（forwarder = null 恢复自动识别）。 */
export async function setPackageForwarding(
  db: AppDb,
  packageId: string,
  input: { forwarder: ForwarderId | null; warehouse?: string | null },
): Promise<boolean> {
  const [pkg] = await db.select({ id: packages.id }).from(packages).where(eq(packages.id, packageId));
  if (!pkg) return false;
  const warehouse = input.warehouse?.trim().slice(0, 80) || null;
  if (input.forwarder === null) {
    await db.delete(packageForwarding).where(eq(packageForwarding.packageId, packageId));
  } else {
    await db
      .insert(packageForwarding)
      .values({ packageId, forwarder: input.forwarder, warehouse, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: packageForwarding.packageId,
        set: { forwarder: input.forwarder, warehouse, updatedAt: new Date() },
      });
  }
  await db.insert(auditLogs).values({
    actor: currentActor(),
    action: "package.forwarder_set",
    objectType: "package",
    objectId: packageId,
    summary:
      input.forwarder === null
        ? "转运商改回自动识别"
        : `转运商设为 ${forwarderName(input.forwarder)}${warehouse ? ` · ${warehouse}` : ""}`,
    diff: { forwarder: input.forwarder, warehouse },
  });
  return true;
}
