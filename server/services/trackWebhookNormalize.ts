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

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function mapShip24Events(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const e = asRecord(item);
      if (!e) return null;
      const description = String(e.status || e.statusMilestone || "").trim();
      const time = String(
        e.occurrenceDatetime || e.datetime || "",
      ).trim();
      if (!description) return null;
      return {
        time: time || undefined,
        description,
        location: e.location ? String(e.location) : undefined,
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
    .map((item) => {
      const e = asRecord(item);
      if (!e) return null;
      const description = String(e.description || e.status || "").trim();
      if (!description) return null;
      return {
        time: e.time ? String(e.time) : undefined,
        description,
        location: e.location ? String(e.location) : undefined,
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
  const trackingNo = String(
    tracker?.trackingNumber ||
      (Array.isArray(shipment?.trackingNumbers)
        ? asRecord(shipment?.trackingNumbers?.[0] as unknown)?.tn
        : "") ||
      "",
  ).trim();
  if (!trackingNo) return null;

  const events = mapShip24Events(tracking.events);
  const carrierFromEvent = events.length
    ? undefined
    : undefined;
  const firstEvent = Array.isArray(tracking.events)
    ? asRecord(tracking.events[0])
    : null;
  const carrier = String(
    firstEvent?.courierCode || tracker?.courierCode || "",
  ).trim();

  return {
    trackingNo,
    carrier: carrier || carrierFromEvent || undefined,
    status: String(
      shipment?.statusMilestone || shipment?.statusCode || "",
    ).trim() || undefined,
    events,
    source: "ship24",
    trackerId: tracker?.trackerId
      ? String(tracker.trackerId)
      : undefined,
  };
}

/** Expand a raw POST body into zero or more normalized track payloads. */
export function normalizeTrackWebhookBody(
  body: Record<string, unknown>,
): NormalizedTrackWebhook[] {
  if (Array.isArray(body.trackings)) {
    const out: NormalizedTrackWebhook[] = [];
    for (const raw of body.trackings) {
      const tracking = asRecord(raw);
      if (!tracking) continue;
      const mapped = fromShip24Tracking(tracking);
      if (mapped) out.push(mapped);
    }
    return out;
  }

  const trackingNo = String(body.trackingNo || body.no || "").trim();
  if (!trackingNo) return [];
  return [
    {
      trackingNo,
      carrier: body.carrier ? String(body.carrier) : undefined,
      status: body.status ? String(body.status) : undefined,
      events: mapGenericEvents(body.events),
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
