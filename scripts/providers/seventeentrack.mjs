/**
 * 17TRACK v2.4 logistics provider.
 * Docs: https://api.17track.net/en/doc
 *
 * Auth header: 17token
 * Prefer getRealTimeTrackInfo for on-demand refresh (does not require prior register).
 */

const BASE = "https://api.17track.net/track/v2.4";

async function post17(path, apiKey, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: {
      "17token": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`17TRACK ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    const msg = json?.message || json?.msg || text.slice(0, 200);
    throw new Error(`17TRACK ${res.status}: ${msg}`);
  }
  return json;
}

function buildPayload(trackingNo, carrierHint, withCacheLevel) {
  const item = { number: String(trackingNo).trim() };
  const code = Number(carrierHint);
  if (Number.isFinite(code) && code > 0) {
    item.carrier = code;
  }
  if (withCacheLevel) {
    // Standard = recent cache (~3h), 1 quota; good for manual refresh
    item.cacheLevel = "Standard";
  }
  return [item];
}

function flattenEvents(acceptedRow) {
  const track = acceptedRow?.track_info || {};
  const providers = track?.tracking?.providers || [];
  const events = [];
  for (const p of providers) {
    for (const e of p.events || []) {
      events.push({
        time: e.time_iso || e.time_utc || e.time_raw?.date || "",
        description:
          e.description || e.description_translation?.description || "",
        location: e.location || e.address?.city || "",
      });
    }
  }
  events.sort((a, b) => String(b.time).localeCompare(String(a.time)));
  return events.filter((e) => e.description);
}

function pickCarrier(acceptedRow) {
  const providers = acceptedRow?.track_info?.tracking?.providers || [];
  const first = providers[0]?.provider;
  return first?.name || first?.alias || undefined;
}

function pickStatus(acceptedRow) {
  const latest = acceptedRow?.track_info?.latest_status;
  if (!latest) return undefined;
  if (typeof latest === "string") return latest;
  return latest.status || latest.stage || latest.sub_status || undefined;
}

function parseAccepted(json) {
  const accepted = json?.data?.accepted || [];
  if (!accepted.length) {
    const rejected = json?.data?.rejected || [];
    const reason =
      rejected[0]?.error?.message ||
      rejected[0]?.message ||
      json?.data?.errors?.[0]?.message ||
      "17TRACK 暂无此单记录";
    return { ok: false, message: reason, events: [], raw: json };
  }
  const row = accepted[0];
  const events = flattenEvents(row);
  return {
    ok: events.length > 0,
    carrier: pickCarrier(row),
    status: pickStatus(row),
    events,
    message: events.length
      ? undefined
      : "接口已连通，但还没有轨迹节点（可稍后重试）。",
    raw: row,
  };
}

export const seventeenTrackProvider = {
  id: "17track",
  name: "17TRACK",
  async query(trackingNo, carrierHint, apiKey) {
    const n = String(trackingNo || "").trim();
    if (!n) {
      return {
        ok: false,
        events: [],
        message: "缺少运单号",
        provider: "17track",
      };
    }
    if (!apiKey) {
      return {
        ok: false,
        events: [],
        message: "缺少 SEVENTEENTRACK_API_KEY",
        provider: "17track",
      };
    }

    let realtimeError = "";

    // 1) Realtime (no prior register required for most carriers)
    try {
      const realtime = await post17(
        "/getRealTimeTrackInfo",
        apiKey,
        buildPayload(n, carrierHint, true),
      );
      const parsed = parseAccepted(realtime);
      if (parsed.ok) {
        return { ...parsed, provider: "17track" };
      }
      // Keep trying register path when empty / rejected
      realtimeError = parsed.message || "";
    } catch (err) {
      realtimeError = err instanceof Error ? err.message : String(err);
    }

    // 2) Register then fetch stored track info
    try {
      await post17("/register", apiKey, buildPayload(n, carrierHint, false));
    } catch {
      // already registered is fine
    }

    try {
      const info = await post17(
        "/gettrackinfo",
        apiKey,
        buildPayload(n, carrierHint, false),
      );
      const parsed = parseAccepted(info);
      return {
        ...parsed,
        provider: "17track",
        message:
          parsed.message ||
          (realtimeError && !parsed.ok
            ? `实时查询未果：${realtimeError}`
            : undefined),
      };
    } catch (err) {
      return {
        ok: false,
        events: [],
        carrier: carrierHint || undefined,
        message: [
          err instanceof Error ? err.message : String(err),
          realtimeError ? `（实时：${realtimeError}）` : "",
        ]
          .filter(Boolean)
          .join(" "),
        provider: "17track",
      };
    }
  },
};
