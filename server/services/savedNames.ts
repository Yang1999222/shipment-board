/**
 * v3.7 存进库里的平台、承运商写法。认得出的用统一写法；认不出的，库里已经有只差大小写、空格的
 * 同一个名字，就跟着用最多的那种，不再多出一种写法。
 */
import { count } from "drizzle-orm";
import { CARRIER_NAMES, carrierKey, carrierName, platformKey, platformName, realCarrier } from "../../shared/domain/names.ts";
import { AMAZON_SITE_LIST } from "../../shared/domain/amazonSite.ts";
import { guessCarrier } from "../../shared/domain/tracking.ts";
import type { AppDb } from "../db/client.ts";
import { orders, packages } from "../db/schema.ts";

const KNOWN_PLATFORMS = new Set(AMAZON_SITE_LIST.map((s) => s.platform));
const KNOWN_CARRIERS = new Set(CARRIER_NAMES);

function mostUsed(rows: { name: string | null; n: number }[], same: (name: string) => boolean): string | null {
  const hits = rows.filter((r): r is { name: string; n: number } => Boolean(r.name) && same(r.name!));
  return hits.sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1))[0]?.name ?? null;
}

export async function savedPlatform(db: AppDb, raw: string | null | undefined): Promise<string> {
  const name = platformName(raw);
  if (!name || KNOWN_PLATFORMS.has(name)) return name;
  const rows = await db.select({ name: orders.platform, n: count() }).from(orders).groupBy(orders.platform);
  const key = platformKey(name);
  return platformName(mostUsed(rows, (n) => platformKey(n) === key)) || name;
}

/** trackingNo：这个包裹的运单号。承运商填的就是它的，当没填。 */
export async function savedCarrier(db: AppDb, raw: string | null | undefined, trackingNo?: string | null): Promise<string> {
  const name = realCarrier(raw, trackingNo);
  if (!name || KNOWN_CARRIERS.has(name)) return name;
  const rows = await db.select({ name: packages.carrier, n: count() }).from(packages).groupBy(packages.carrier);
  const key = carrierKey(name);
  return carrierName(mostUsed(rows, (n) => carrierKey(n) === key)) || name;
}

/** 手填单号时存的承运商：没填的按单号认，认不出就留空。 */
export async function carrierForNumber(db: AppDb, raw: string | null | undefined, trackingNo: string | null | undefined): Promise<string> {
  return (await savedCarrier(db, raw, trackingNo)) || carrierName(guessCarrier(trackingNo ?? "")?.name);
}
