import type { LogisticsEvent } from "./types.ts";

function toMillis(isoOrLocal: string): number {
  const t = Date.parse(isoOrLocal);
  if (Number.isNaN(t)) {
    throw new Error(`Invalid event time: ${isoOrLocal}`);
  }
  return t;
}

/**
 * Progress is ordered by logistics event time, not mail arrival time.
 * An older event must not replace a newer progress summary.
 */
export function shouldApplyEventProgress(
  currentOccurredAt: string | null | undefined,
  incomingOccurredAt: string,
): boolean {
  if (!currentOccurredAt) return true;
  return toMillis(incomingOccurredAt) >= toMillis(currentOccurredAt);
}

export function pickLatestEvent(
  events: LogisticsEvent[],
): LogisticsEvent | null {
  if (events.length === 0) return null;
  return [...events].sort(
    (a, b) => toMillis(b.occurredAt) - toMillis(a.occurredAt),
  )[0]!;
}

/**
 * User-confirmed events are locked: automatic processing must not overwrite them.
 */
export function canAutoOverwriteEvent(event: LogisticsEvent): boolean {
  return event.isUserConfirmed !== true;
}
