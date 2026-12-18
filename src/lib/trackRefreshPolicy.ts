/** Auto-refresh cooldown for in-transit packages (session + guidance for UI). */
export const TRACK_AUTO_TTL_MS = 15 * 60 * 1000;

/** Server-side minimum interval between provider calls unless force=true. */
export const TRACK_SERVER_COOLDOWN_MS = 10 * 60 * 1000;

const CACHE_KEY = "wuliu-track-auto-v1";

export function isTerminalTrackStatus(input: {
  status?: string | null;
  filterTag?: string | null;
  stage?: string | null;
}): boolean {
  if (input.filterTag === "done") return true;
  const stage = String(input.stage || "").toLowerCase();
  if (stage === "delivered" || stage === "cancelled") return true;
  const status = String(input.status || "").trim();
  if (status === "已签收" || status === "已取消") return true;
  // Warehouse / 待集运 is not terminal final delivery.
  if (status === "待集运" || stage === "at_warehouse") return false;
  const lower = status.toLowerCase();
  if (lower.includes("undeliver")) return false;
  return (
    /\bdelivered\b/.test(lower) ||
    lower.includes("cancel") ||
    status.includes("签收")
  );
}

export type AutoRefreshDecision = {
  refresh: boolean;
  reason:
    | "ok"
    | "no_tracking"
    | "terminal"
    | "cooldown"
    | "disabled";
};

/** Decide whether opening a detail page should hit the logistics provider. */
export function shouldAutoRefreshTrack(input: {
  autoRefresh?: boolean;
  trackingNo?: string | null;
  status?: string | null;
  filterTag?: string | null;
  stage?: string | null;
  lastAutoAtMs?: number | null;
  nowMs?: number;
  ttlMs?: number;
}): AutoRefreshDecision {
  if (!input.autoRefresh) return { refresh: false, reason: "disabled" };
  if (!String(input.trackingNo || "").trim()) {
    return { refresh: false, reason: "no_tracking" };
  }
  if (
    isTerminalTrackStatus({
      status: input.status,
      filterTag: input.filterTag,
      stage: input.stage,
    })
  ) {
    return { refresh: false, reason: "terminal" };
  }
  const now = input.nowMs ?? Date.now();
  const ttl = input.ttlMs ?? TRACK_AUTO_TTL_MS;
  const last = input.lastAutoAtMs;
  if (typeof last === "number" && Number.isFinite(last) && now - last < ttl) {
    return { refresh: false, reason: "cooldown" };
  }
  return { refresh: true, reason: "ok" };
}

type CacheMap = Record<string, number>;

function readCache(): CacheMap {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as CacheMap;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeCache(map: CacheMap) {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(map));
  } catch {
    // quota / private mode — ignore
  }
}

export function getTrackAutoCacheAt(packageId: string): number | null {
  const ts = readCache()[packageId];
  return typeof ts === "number" && Number.isFinite(ts) ? ts : null;
}

export function markTrackAutoCache(
  packageId: string,
  atMs: number = Date.now(),
): void {
  if (!packageId) return;
  const map = readCache();
  map[packageId] = atMs;
  // Drop stale entries older than 2 days to keep the blob small
  const cutoff = atMs - 2 * 24 * 60 * 60 * 1000;
  for (const [id, ts] of Object.entries(map)) {
    if (typeof ts !== "number" || ts < cutoff) delete map[id];
  }
  writeCache(map);
}

function asTimeMs(value: Date | string | number | null | undefined): number | null {
  if (value == null) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  const t = Date.parse(String(value));
  return Number.isFinite(t) ? t : null;
}

/** Server helper: skip provider when terminal or recently refreshed. */
export function shouldSkipProviderRefresh(input: {
  stage?: string | null;
  /** Last successful/attempted provider call (e.g. audit package.track_refresh). */
  lastProviderCallAt?: Date | string | number | null;
  force?: boolean;
  nowMs?: number;
  cooldownMs?: number;
}): { skip: boolean; reason?: "terminal_stage" | "cooldown" } {
  if (input.force) return { skip: false };
  const stage = String(input.stage || "").toLowerCase();
  if (stage === "delivered" || stage === "cancelled") {
    return { skip: true, reason: "terminal_stage" };
  }
  const last = asTimeMs(input.lastProviderCallAt);
  if (last == null) return { skip: false };
  const now = input.nowMs ?? Date.now();
  const cool = input.cooldownMs ?? TRACK_SERVER_COOLDOWN_MS;
  if (now - last < cool) {
    return { skip: true, reason: "cooldown" };
  }
  return { skip: false };
}
