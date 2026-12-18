import { shouldApplyEventProgress } from "../domain/events.ts";

export type TimelineEvent = {
  time: string;
  description: string;
};

/** Stable fingerprint for deduping provider / paste events. */
export function eventFingerprint(e: TimelineEvent): string {
  const time = (e.time || "").trim();
  const desc = (e.description || "").trim().replace(/\s+/g, " ");
  return `${time}|${desc}`.toLowerCase();
}

/**
 * Merge incoming events into existing timeline without duplicates.
 * Newer progress wins for "latest"; older events may still be appended
 * if their fingerprint is new, but must not replace a newer latest summary.
 */
export function mergeTimelineEvents(
  existing: TimelineEvent[],
  incoming: TimelineEvent[],
): { events: TimelineEvent[]; latest: string; added: number } {
  const map = new Map<string, TimelineEvent>();
  for (const e of existing) {
    if (!e.description?.trim()) continue;
    map.set(eventFingerprint(e), e);
  }

  let added = 0;
  for (const e of incoming) {
    if (!e.description?.trim()) continue;
    const fp = eventFingerprint(e);
    if (map.has(fp)) continue;
    map.set(fp, e);
    added += 1;
  }

  const events = [...map.values()].sort((a, b) => {
    const ta = Date.parse(a.time) || 0;
    const tb = Date.parse(b.time) || 0;
    if (ta !== tb) return tb - ta;
    return a.description.localeCompare(b.description);
  });

  const latestEvent = events[0];
  const previousLatest = existing[0];
  let latest = previousLatest?.description || "";
  if (latestEvent) {
    if (
      !previousLatest?.time ||
      shouldApplyEventProgress(previousLatest.time, latestEvent.time || previousLatest.time)
    ) {
      latest = latestEvent.description;
    } else {
      latest = previousLatest.description;
    }
  }

  return { events, latest, added };
}
