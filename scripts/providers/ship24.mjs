/**
 * Ship24 Tracking API provider (per-shipment plan).
 * Docs: https://docs.ship24.com/trackers
 *
 * Auth: Authorization Bearer SHIP24_API_KEY
 * Flow: POST /trackers/track (idempotent create + sync results).
 */

const BASE = "https://api.ship24.com/public/v1";

function headers(apiKey) {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
}

async function readJson(res) {
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Ship24 ${res.status}: ${text.slice(0, 200)}`);
  }
  return { json, text };
}

function firstError(json) {
  const err = Array.isArray(json?.errors) ? json.errors[0] : null;
  if (!err) return null;
  const code = err.code || err.error || "";
  const message = err.message || "";
  return { code: String(code), message: String(message) };
}

function courierCodeOrOmit(carrierHint) {
  const hint = String(carrierHint || "").trim().toLowerCase();
  if (!hint) return undefined;
  // Ship24 courier codes look like `us-post` / `dhl` / `china-post`
  if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(hint)) return undefined;
  if (["unknown", "mockcarrier", "other"].includes(hint)) return undefined;
  return hint;
}

function mapTracking(row, jsonFallback) {
  if (!row) {
    return {
      ok: false,
      message: "Ship24 暂无此单记录。",
      events: [],
      carrier: undefined,
      status: undefined,
      provider: "ship24",
      raw: jsonFallback,
    };
  }

  const events = (row.events || [])
    .map((e) => ({
      time: e.occurrenceDatetime || e.datetime || "",
      description: e.status || e.statusMilestone || "",
      location: e.location || "",
      order: typeof e.order === "number" ? e.order : undefined,
    }))
    .filter((e) => e.description);

  // Newest first for board timeline (Ship24 order: lower = older).
  events.sort((a, b) => {
    if (a.order != null && b.order != null) return b.order - a.order;
    return String(b.time).localeCompare(String(a.time));
  });

  const carrier =
    row.events?.find((e) => e.courierCode)?.courierCode ||
    row.tracker?.courierCode ||
    undefined;
  const status =
    row.shipment?.statusMilestone ||
    row.shipment?.statusCode ||
    row.events?.[0]?.statusMilestone ||
    undefined;

  return {
    ok: events.length > 0,
    carrier,
    status,
    events: events.map(({ time, description, location }) => ({
      time,
      description,
      location,
    })),
    message: events.length
      ? undefined
      : "接口已连通，但还没有轨迹节点。",
    provider: "ship24",
    raw: {
      trackerId: row.tracker?.trackerId,
      tracking: row,
      envelope: jsonFallback,
    },
  };
}

export const ship24Provider = {
  id: "ship24",
  name: "Ship24",
  async query(trackingNo, carrierHint, apiKey) {
    const n = String(trackingNo || "").trim();
    if (!n) {
      return {
        ok: false,
        events: [],
        message: "缺少运单号",
        provider: "ship24",
      };
    }
    if (!apiKey) {
      return {
        ok: false,
        events: [],
        message: "缺少 SHIP24_API_KEY",
        provider: "ship24",
      };
    }

    const body = { trackingNumber: n };
    const courier = courierCodeOrOmit(carrierHint);
    if (courier) body.courierCode = [courier];

    const res = await fetch(`${BASE}/trackers/track`, {
      method: "POST",
      headers: headers(apiKey),
      body: JSON.stringify(body),
    });
    const { json, text } = await readJson(res);

    if (!res.ok) {
      const err = firstError(json);
      const detail =
        err?.message ||
        err?.code ||
        text.slice(0, 200) ||
        String(res.status);
      const codePart = err?.code ? `${err.code}: ` : "";
      throw new Error(`Ship24 ${res.status}: ${codePart}${detail}`);
    }

    const trackings = Array.isArray(json?.data?.trackings)
      ? json.data.trackings
      : [];
    if (!trackings.length) {
      return {
        ok: false,
        events: [],
        message: "Ship24 已响应，但暂无 tracker 结果。",
        provider: "ship24",
        raw: json,
      };
    }

    return mapTracking(trackings[0], json);
  },
};
