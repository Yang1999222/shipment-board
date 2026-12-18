/**
 * AfterShip Tracking API (version 2024-04).
 * Docs: https://www.aftership.com/docs/tracking/quickstart/api-quick-start
 *
 * Auth header: as-api-key
 * Flow: look the number up → if AfterShip does not track it yet, create a
 * tracking (AfterShip detects the carrier) → return what it has. A new
 * tracking usually has no checkpoints until AfterShip polls the carrier.
 */

const BASE = "https://api.aftership.com/tracking/2024-04";

function headers(apiKey) {
  return { "as-api-key": apiKey, "Content-Type": "application/json" };
}

async function call(path, apiKey, init = {}) {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: headers(apiKey) });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`AfterShip ${res.status}: ${text.slice(0, 200)}`);
  }
  return { res, json };
}

function fail(res, json) {
  const code = json?.meta?.code;
  const msg = json?.meta?.message || json?.meta?.type || "请求失败";
  // 4003 TRACKING_ALREADY_EXIST is handled by the caller, not an error.
  throw new Error(`AfterShip ${res.status}: ${msg}${code ? `（${code}）` : ""}`);
}

/** AfterShip slugs for carrier names the board already knows. */
const SLUGS = {
  sf: "sf-express",
  "sf-express": "sf-express",
  顺丰: "sf-express",
  dhl: "dhl",
  ups: "ups",
  fedex: "fedex",
  usps: "usps",
  ems: "china-ems",
  "japan post": "japan-post",
  日本郵便: "japan-post",
  yamato: "taqbin-jp",
  ヤマト: "taqbin-jp",
  sagawa: "sagawa",
  佐川: "sagawa",
  yto: "yto",
  圆通: "yto",
  zto: "zto-express",
  中通: "zto-express",
  sto: "sto",
  申通: "sto",
  yunda: "yunda",
  韵达: "yunda",
  jd: "jd",
  京东: "jd",
  cainiao: "cainiao",
  菜鸟: "cainiao",
  "4px": "4px",
};

export function afterShipSlug(carrierHint) {
  const hint = String(carrierHint || "").trim().toLowerCase();
  if (!hint) return "";
  if (SLUGS[hint]) return SLUGS[hint];
  // v2.34.1「UPS（USPS 派送）」: the number is a USPS barcode, USPS tracks it.
  if (/\busps\b/.test(hint)) return "usps";
  for (const [name, slug] of Object.entries(SLUGS)) {
    if (hint.includes(name)) return slug;
  }
  return "";
}

/** The tracking object, whatever list / single shape the response uses. */
function pickTracking(json, trackingNo) {
  const data = json?.data;
  if (!data) return null;
  const list = Array.isArray(data.trackings)
    ? data.trackings
    : data.tracking
      ? [data.tracking]
      : data.tracking_number
        ? [data]
        : [];
  const no = String(trackingNo).toUpperCase();
  return list.find((t) => String(t.tracking_number || "").toUpperCase() === no) || list[0] || null;
}

export function mapAfterShipTracking(t, raw) {
  if (!t) {
    return {
      ok: false,
      events: [],
      message: "AfterShip 暂无此单记录。",
      provider: "aftership",
      raw,
    };
  }
  const events = (t.checkpoints || [])
    .map((c) => ({
      time: c.checkpoint_time || c.created_at || "",
      description: c.message || c.subtag_message || c.tag || "",
      location:
        c.location ||
        [c.city, c.state, c.country_region_name || c.country_name].filter(Boolean).join(" ") ||
        "",
    }))
    .filter((e) => e.description)
    .sort((a, b) => String(b.time).localeCompare(String(a.time)));
  return {
    ok: events.length > 0,
    carrier: t.slug || undefined,
    status: t.tag || undefined,
    events,
    message: events.length ? undefined : "已在 AfterShip 建单，还没有轨迹，稍后再刷新。",
    provider: "aftership",
    raw,
  };
}

export const afterShipProvider = {
  id: "aftership",
  name: "AfterShip",
  async query(trackingNo, carrierHint, apiKey) {
    const n = String(trackingNo || "").trim();
    if (!n) return { ok: false, events: [], message: "缺少运单号", provider: "aftership" };
    if (!apiKey) {
      return { ok: false, events: [], message: "未配置 AfterShip API Key", provider: "aftership" };
    }

    const found = await call(`/trackings?tracking_numbers=${encodeURIComponent(n)}`, apiKey);
    if (!found.res.ok) fail(found.res, found.json);
    const existing = pickTracking(found.json, n);
    if (existing) return mapAfterShipTracking(existing, found.json);

    const slug = afterShipSlug(carrierHint);
    const created = await call("/trackings", apiKey, {
      method: "POST",
      body: JSON.stringify(slug ? { tracking_number: n, slug } : { tracking_number: n }),
    });
    if (created.json?.meta?.code === 4003) {
      // Created meanwhile (or under another slug): read it back.
      const again = await call(`/trackings?tracking_numbers=${encodeURIComponent(n)}`, apiKey);
      return mapAfterShipTracking(pickTracking(again.json, n), again.json);
    }
    if (!created.res.ok) fail(created.res, created.json);
    return mapAfterShipTracking(pickTracking(created.json, n), created.json);
  },
  /** Key check without creating anything: list the account's couriers. */
  async ping(apiKey) {
    const { res, json } = await call("/couriers", apiKey);
    if (!res.ok) fail(res, json);
    const n = Array.isArray(json?.data?.couriers) ? json.data.couriers.length : 0;
    return { ok: true, message: `密钥有效，账号已启用 ${n} 家承运商。` };
  },
};
