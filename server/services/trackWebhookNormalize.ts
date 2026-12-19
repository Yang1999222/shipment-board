/**
 * Normalize inbound track webhook bodies (generic board shape or Ship24).
 */

export type NormalizedTrackWebhook = {
  trackingNo: string;
  carrier?: string;
  status?: string;
  events: { time?: string; description?: string; location?: string }[];
  source: "generic" | "ship24";
  trackerId?: string;
};

const MAX_WEBHOOK_TRACKINGS = 50;
const MAX_WEBHOOK_EVENTS = 100;
const MAX_TRACKING_NO_LEN = 64;
const MAX_CARRIER_LEN = 40;
const MAX_STATUS_LEN = 80;
const MAX_EVENT_TEXT_LEN = 500;
const MAX_TIME_LEN = 80;
const MAX_TRACKER_ID_LEN = 120;

function trimCap(v: unknown, max: number): string {
  if (v === undefined || v === null) return "";
  return String(v).trim().slice(0, max);
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function mapShip24Events(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, MAX_WEBHOOK_EVENTS)
    .map((item) => {
      const e = asRecord(item);
      if (!e) return null;
      const description = trimCap(e.status || e.statusMilestone || "", MAX_EVENT_TEXT_LEN);
      const time = trimCap(e.occurrenceDatetime || e.datetime || "", MAX_TIME_LEN);
      if (!description) return null;
      return {
        time: time || undefined,
        description,
        location: e.location ? trimCap(e.location, MAX_EVENT_TEXT_LEN) || undefined : undefined,
      };
    })
    .filter(Boolean) as {
    time?: string;
    description?: string;
    location?: string;
  }[];
}

function mapGenericEvents(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, MAX_WEBHOOK_EVENTS)
    .map((item) => {
      const e = asRecord(item);
      if (!e) return null;
      const description = trimCap(e.description || e.status || "", MAX_EVENT_TEXT_LEN);
      if (!description) return null;
      return {
        time: e.time ? trimCap(e.time, MAX_TIME_LEN) || undefined : undefined,
        description,
        location: e.location ? trimCap(e.location, MAX_EVENT_TEXT_LEN) || undefined : undefined,
      };
    })
    .filter(Boolean) as {
    time?: string;
    description?: string;
    location?: string;
  }[];
}

function fromShip24Tracking(
  tracking: Record<string, unknown>,
): NormalizedTrackWebhook | null {
  const tracker = asRecord(tracking.tracker);
  const shipment = asRecord(tracking.shipment);
  const trackingNo = trimCap(
    tracker?.trackingNumber ||
      (Array.isArray(shipment?.trackingNumbers)
        ? asRecord(shipment?.trackingNumbers?.[0] as unknown)?.tn
        : "") ||
      "",
    MAX_TRACKING_NO_LEN,
  );
  if (!trackingNo) return null;

  const events = mapShip24Events(tracking.events);
  const firstEvent = Array.isArray(tracking.events)
    ? asRecord(tracking.events[0])
    : null;
  const carrier = trimCap(
    firstEvent?.courierCode || tracker?.courierCode || "",
    MAX_CARRIER_LEN,
  );

  return {
    trackingNo,
    carrier: carrier || undefined,
    status:
      trimCap(shipment?.statusMilestone || shipment?.statusCode || "", MAX_STATUS_LEN) ||
      undefined,
    events,
    source: "ship24",
    trackerId: tracker?.trackerId
      ? trimCap(tracker.trackerId, MAX_TRACKER_ID_LEN) || undefined
      : undefined,
  };
}

/** Expand a raw POST body into zero or more normalized track payloads. */
export function normalizeTrackWebhookBody(
  body: unknown,
): NormalizedTrackWebhook[] {
  const rec = asRecord(body);
  if (!rec) return [];
  if (Array.isArray(rec.trackings)) {
    const out: NormalizedTrackWebhook[] = [];
    for (const raw of rec.trackings.slice(0, MAX_WEBHOOK_TRACKINGS)) {
      const tracking = asRecord(raw);
      if (!tracking) continue;
      const mapped = fromShip24Tracking(tracking);
      if (mapped) out.push(mapped);
    }
    return out;
  }

  const trackingNo = trimCap(rec.trackingNo || rec.no || "", MAX_TRACKING_NO_LEN);
  if (!trackingNo) return [];
  return [
    {
      trackingNo,
      carrier: rec.carrier ? trimCap(rec.carrier, MAX_CARRIER_LEN) || undefined : undefined,
      status: rec.status ? trimCap(rec.status, MAX_STATUS_LEN) || undefined : undefined,
      events: mapGenericEvents(rec.events),
      source: "generic",
    },
  ];
}

/** Accept x-track-webhook-token / x-webhook-token / Authorization Bearer. */
export function extractWebhookToken(headers: Record<string, unknown>): string {
  const x =
    headers["x-track-webhook-token"] ||
    headers["x-webhook-token"] ||
    "";
  if (typeof x === "string" && x.trim()) return x.trim();
  if (Array.isArray(x) && typeof x[0] === "string") return x[0].trim();
  const auth = headers.authorization || headers.Authorization || "";
  const authStr = Array.isArray(auth) ? String(auth[0] || "") : String(auth || "");
  const m = /^Bearer\s+(.+)$/i.exec(authStr.trim());
  return m?.[1]?.trim() || "";
}
