/**
 * v2.23.0 自定义地名 +「认不出的地名」报告（运输地图）。
 *
 * - 报告：最近 180 天、没取消的包裹里认不出地名的物流（最多看最近 5000 条），从里面挑像地名的词
 *   （src/domain/placeWords.ts），按涉及几票、几条排序。已经加过 / 忽略过的、能认出来的不列。
 * - 自定义地名：一个词 → 自带表里的某个地方，或者一个新地点（名字 + 经纬度），或者「不是地名」。
 *   存在 custom_places；用之前 setCustomPlaces 装进 src/domain/places.ts（服务端每次算地图前装一次）。
 * 数据只在本机，不连外网。
 */
import { asc, eq, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { keep } from "../db/keep.ts";
import { auditLogs, customPlaces } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { eventPlace, isIgnoredWord, placeByKey, placeIn, setCustomPlaces, type CustomPlace } from "../../src/domain/places.ts";
import { candidateWords } from "../../src/domain/placeWords.ts";

const WINDOW_DAYS = 180;
const SCAN_LIMIT = 5000;
const REPORT_LIMIT = 30;

type Row = Record<string, unknown>;

async function rows(db: AppDb, q: ReturnType<typeof sql>): Promise<Row[]> {
  const r = (await db.execute(q)) as unknown as { rows?: Row[] } | Row[];
  return Array.isArray(r) ? r : r.rows || [];
}

export async function listCustomPlaces(db: AppDb): Promise<CustomPlace[]> {
  const list = await db.select().from(customPlaces).orderBy(asc(customPlaces.createdAt));
  return list.map((c) => ({
    id: c.id,
    alias: c.alias,
    placeKey: c.placeKey,
    label: c.label,
    lat: c.lat,
    lon: c.lon,
    country: c.country,
    ignored: c.ignored,
  }));
}

/** 从库里读出来装进地名表；返回读到的。 */
export async function loadCustomPlaces(db: AppDb): Promise<CustomPlace[]> {
  const list = await listCustomPlaces(db);
  setCustomPlaces(list);
  return list;
}

export type PlaceWord = { word: string; packages: number; events: number; example: string; lastAt: string };

export type PlaceWordsReport = {
  ok: true;
  words: PlaceWord[];
  /** 认不出地名的物流条数（看过的范围里） */
  unknownEvents: number;
  scanned: number;
  windowDays: number;
};

/** 多读了一张就要加进来。 */
export const PLACE_WORD_TABLES = ["events", "packages", "custom_places"];
/** 用到的表没变、同一天，就给上次那份。 */
export const unknownPlaces = (db: AppDb, day: string) => keep(db, "unknown_places", PLACE_WORD_TABLES, () => placeWordsReport(db), day);

export async function placeWordsReport(db: AppDb, nowMs = Date.now()): Promise<PlaceWordsReport> {
  await loadCustomPlaces(db);
  const since = new Date(nowMs - WINDOW_DAYS * 86_400_000);
  const found = await rows(
    db,
    sql`SELECT e.object_id, e.summary, e.raw_text, e.occurred_at
        FROM events e JOIN packages p ON p.id = e.object_id
        WHERE e.object_type = 'package' AND p.stage <> 'cancelled' AND e.occurred_at >= ${since}
        ORDER BY e.occurred_at DESC
        LIMIT ${SCAN_LIMIT}`,
  );
  const tally = new Map<string, { word: string; pkgs: Set<string>; events: number; example: string; lastAt: string }>();
  let unknownEvents = 0;
  for (const r of found) {
    const summary = String(r.summary || "");
    const raw = (r.raw_text as string | null) || null;
    if (eventPlace(summary, raw)) continue;
    unknownEvents++;
    const words = candidateWords(summary);
    for (const w of words) {
      if (placeIn(w) || isIgnoredWord(w)) continue;
      const k = w.toLowerCase();
      const t = tally.get(k) || { word: w, pkgs: new Set<string>(), events: 0, example: summary.slice(0, 100), lastAt: new Date(r.occurred_at as string).toISOString() };
      t.pkgs.add(String(r.object_id));
      t.events++;
      tally.set(k, t);
    }
  }
  const words = [...tally.values()]
    .sort((a, b) => b.pkgs.size - a.pkgs.size || b.events - a.events || a.word.localeCompare(b.word))
    .slice(0, REPORT_LIMIT)
    .map((t) => ({ word: t.word, packages: t.pkgs.size, events: t.events, example: t.example, lastAt: t.lastAt }));
  return { ok: true, words, unknownEvents, scanned: found.length, windowDays: WINDOW_DAYS };
}

export type CustomPlaceInput = {
  alias?: unknown;
  placeKey?: unknown;
  label?: unknown;
  lat?: unknown;
  lon?: unknown;
  country?: unknown;
  ignored?: unknown;
};

type AddResult = { ok: true; place: CustomPlace } | { ok: false; status: number; code: string; message: string };

const num = (v: unknown) => (v === "" || v == null ? NaN : Number(v));

export async function addCustomPlace(db: AppDb, input: CustomPlaceInput, actor = currentActor()): Promise<AddResult> {
  const alias = String(input.alias ?? "").trim().replace(/\s+/g, " ");
  if (alias.length < 2 || alias.length > 40) return { ok: false, status: 400, code: "bad_alias", message: "地名要 2–40 个字" };
  const ignored = input.ignored === true;
  let placeKey: string | null = null;
  let label: string | null = null;
  let lat: number | null = null;
  let lon: number | null = null;
  let country: string | null = null;
  if (!ignored) {
    const key = String(input.placeKey ?? "").trim();
    if (key) {
      const p = placeByKey(key);
      if (!p || key.startsWith("custom-")) return { ok: false, status: 400, code: "bad_place", message: "没有这个地点" };
      placeKey = key;
    } else {
      label = String(input.label ?? "").trim() || alias;
      lat = num(input.lat);
      lon = num(input.lon);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
        return { ok: false, status: 400, code: "bad_coords", message: "纬度要在 -90 到 90、经度要在 -180 到 180 之间" };
      }
      country = String(input.country ?? "").trim().toUpperCase().slice(0, 3) || null;
      if (label.length > 40) return { ok: false, status: 400, code: "bad_label", message: "名字最多 40 个字" };
    }
  }
  const [dup] = await db.select({ id: customPlaces.id }).from(customPlaces).where(sql`lower(${customPlaces.alias}) = lower(${alias})`);
  if (dup) return { ok: false, status: 409, code: "exists", message: "这个词已经加过了，先删掉再加" };
  const [row] = await db.insert(customPlaces).values({ alias, placeKey, label, lat, lon, country, ignored }).returning();
  await db.insert(auditLogs).values({
    actor,
    action: "place.custom_add",
    objectType: "custom_place",
    objectId: row!.id,
    summary: ignored ? `「${alias}」不是地名` : `地名「${alias}」→ ${placeKey ? placeByKey(placeKey)!.label : `${label}（${lat}, ${lon}）`}`,
    diff: { alias, placeKey, label, lat, lon, country, ignored },
  });
  await loadCustomPlaces(db);
  return { ok: true, place: { id: row!.id, alias, placeKey, label, lat, lon, country, ignored } };
}

export async function removeCustomPlace(db: AppDb, id: string, actor = currentActor()): Promise<boolean> {
  const [row] = await db.delete(customPlaces).where(eq(customPlaces.id, id)).returning();
  if (!row) return false;
  await db.insert(auditLogs).values({
    actor,
    action: "place.custom_remove",
    objectType: "custom_place",
    objectId: id,
    summary: `删掉地名「${row.alias}」`,
    diff: { alias: row.alias },
  });
  await loadCustomPlaces(db);
  return true;
}
