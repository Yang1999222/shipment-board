/**
 * TrackingMore v4 logistics provider.
 * Docs: https://www.trackingmore.com/api-docs
 *
 * Auth header: Tracking-Api-Key
 * Flow: get → if missing → detect courier → create → get again.
 * v2.61.1：包裹上填了承运商时，只认 TrackingMore 里这家的记录；
 * 没有（比如之前被自动识别成别家）就按这家再登记一次。查询成功但没数据也去登记。
 */
import { trackingMoreCourier } from "./carrierCodes.mjs";

const BASE = "https://api.trackingmore.com/v4";

function headers(apiKey) {
  return {
    "Tracking-Api-Key": apiKey,
    "Content-Type": "application/json",
  };
}

async function readJson(res) {
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`TrackingMore ${res.status}: ${text.slice(0, 200)}`);
  }
  return { json, text };
}

function metaCode(json) {
  const code = json?.meta?.code;
  return Number.isFinite(Number(code)) ? Number(code) : null;
}

function mapRow(row, jsonFallback) {
  if (!row) {
    return {
      ok: false,
      message: "TrackingMore 暂无此单记录。",
      events: [],
      carrier: undefined,
      status: undefined,
      provider: "trackingmore",
      raw: jsonFallback,
    };
  }
  const events = (row.origin_info?.trackinfo || row.trackinfo || [])
    .map((e) => ({
      time: e.checkpoint_date || e.Date || e.time || "",
      description:
        e.tracking_detail || e.StatusDescription || e.description || "",
      location: e.location || e.Location || "",
    }))
    .filter((e) => e.description);
  return {
    ok: events.length > 0,
    carrier: row.courier_code || undefined,
    status: row.delivery_status || row.status || undefined,
    events,
    message: events.length
      ? undefined
      : `接口已连通，但还没有轨迹节点${row.courier_code ? `（TrackingMore 按 ${row.courier_code} 查）` : ""}。`,
    provider: "trackingmore",
    raw: row,
  };
}

async function getTracking(trackingNo, apiKey) {
  const res = await fetch(
    `${BASE}/trackings/get?tracking_numbers=${encodeURIComponent(trackingNo)}`,
    { headers: headers(apiKey) },
  );
  const { json, text } = await readJson(res);
  return { res, json, text };
}

/** 认不出的名称：像 TrackingMore 代码（小写 slug）就先试，被拒再自动识别（以前的做法）。 */
function courierCodeOrOmit(carrierHint) {
  const hint = String(carrierHint || "").trim().toLowerCase();
  if (!hint) return undefined;
  if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(hint)) return undefined;
  if (["unknown", "mockcarrier", "other"].includes(hint)) return undefined;
  return hint;
}

function rowsOf(json) {
  return Array.isArray(json?.data) ? json.data.filter(Boolean) : [];
}

/** 有想要的承运商就只取那家的记录；没指定就取第一条。 */
function pickRow(rows, want) {
  if (!want) return rows[0];
  return rows.find((r) => String(r?.courier_code || "").toLowerCase() === want);
}

async function detectCourierCode(trackingNo, apiKey) {
  const res = await fetch(`${BASE}/couriers/detect`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify({ tracking_number: String(trackingNo).trim() }),
  });
  const { json } = await readJson(res);
  const list = Array.isArray(json?.data) ? json.data : [];
  const code = list[0]?.courier_code;
  return typeof code === "string" && code.trim() ? code.trim() : undefined;
}

async function createTracking(trackingNo, courierCode, apiKey) {
  const body = { tracking_number: String(trackingNo).trim() };
  if (courierCode) body.courier_code = courierCode;
  const res = await fetch(`${BASE}/trackings/create`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify(body),
  });
  const { json, text } = await readJson(res);
  return { res, json, text };
}

function needsCreate(json) {
  const code = metaCode(json);
  if (code === 4102) return true;
  const msg = String(json?.meta?.message || "").toLowerCase();
  return msg.includes("create a tracking") || msg.includes("no exists");
}

function createAccepted(created) {
  const code = metaCode(created.json);
  return (
    created.res.ok ||
    code === 200 ||
    code === 201 ||
    code === 4016 // already exists
  );
}

export const trackingMoreProvider = {
  id: "trackingmore",
  name: "TrackingMore",
  async query(trackingNo, carrierHint, apiKey) {
    const n = String(trackingNo || "").trim();
    if (!n) {
      return {
        ok: false,
        events: [],
        message: "缺少运单号",
        provider: "trackingmore",
      };
    }
    if (!apiKey) {
      return {
        ok: false,
        events: [],
        message: "缺少 TRACKINGMORE_API_KEY",
        provider: "trackingmore",
      };
    }

    const want = trackingMoreCourier(carrierHint);
    let first = await getTracking(n, apiKey);
    const firstRows = first.res.ok ? rowsOf(first.json) : [];
    if (first.res.ok) {
      const row = pickRow(firstRows, want);
      if (row) return mapRow(row, first.json);
      // 没有记录，或记录是别家的 → 往下登记
    } else if (!needsCreate(first.json)) {
      const msg =
        first.json?.meta?.message || first.text.slice(0, 200) || first.res.status;
      throw new Error(`TrackingMore ${first.res.status}: ${msg}`);
    }

    const wrong = want ? firstRows.map((r) => r?.courier_code).filter(Boolean) : [];
    let courier = want || courierCodeOrOmit(carrierHint) || (await detectCourierCode(n, apiKey));
    let created = await createTracking(n, courier, apiKey);

    // If hint/detect code rejected, retry once with a fresh detect (or omit)
    // 包裹上指定了承运商时不换成别家（换了就又查错了）
    if (!want && !createAccepted(created) && metaCode(created.json) === 4120) {
      const detected = await detectCourierCode(n, apiKey);
      if (detected && detected !== courier) {
        courier = detected;
        created = await createTracking(n, courier, apiKey);
      } else if (courier) {
        created = await createTracking(n, undefined, apiKey);
      }
    }

    if (!createAccepted(created)) {
      const msg =
        created.json?.meta?.message ||
        created.text.slice(0, 200) ||
        created.res.status;
      if (wrong.length) {
        return {
          ok: false,
          events: [],
          carrier: undefined,
          message: `TrackingMore 里这个单号登记成了 ${wrong.join(" / ")}，按 ${want} 重新登记没成功：${msg}。请在 TrackingMore 后台删掉那条记录后再刷新。`,
          provider: "trackingmore",
          errorClass: "carrier_mismatch",
          raw: { create: created.json },
        };
      }
      throw new Error(
        `TrackingMore create ${created.res.status}: ${msg}（查询：${first.json?.meta?.message || first.res.status}）`,
      );
    }

    const second = await getTracking(n, apiKey);
    if (!second.res.ok) {
      const msg =
        second.json?.meta?.message ||
        second.text.slice(0, 200) ||
        second.res.status;
      return {
        ok: false,
        events: [],
        carrier: courier,
        message: `已向 TrackingMore 建单，但暂无轨迹：${msg}`,
        provider: "trackingmore",
        raw: { create: created.json, get: second.json },
      };
    }
    const secondRows = rowsOf(second.json);
    const row = pickRow(secondRows, want) || (want ? undefined : secondRows[0]);
    if (!row && wrong.length && metaCode(created.json) === 4016) {
      // TrackingMore 说「已存在」却拿不到这家的记录：它只按单号认，没登记成
      return {
        ok: false,
        events: [],
        carrier: undefined,
        message: `TrackingMore 里这个单号登记成了 ${wrong.join(" / ")}，按 ${want} 重新登记被拒（已存在）。请在 TrackingMore 后台删掉那条记录后再刷新。`,
        provider: "trackingmore",
        errorClass: "carrier_mismatch",
        raw: { create: created.json, get: second.json },
      };
    }
    if (!row && wrong.length) {
      return {
        ok: false,
        events: [],
        carrier: undefined,
        message: `已按 ${want} 向 TrackingMore 登记，轨迹稍后可用（之前登记成了 ${wrong.join(" / ")}）。`,
        provider: "trackingmore",
        raw: { create: created.json, get: second.json },
      };
    }
    const mapped = mapRow(row, second.json);
    if (!mapped.ok) {
      mapped.message = mapped.message
        ? `已建单：${mapped.message}`
        : "已建单，轨迹稍后可用。";
      mapped.carrier = mapped.carrier || courier;
    }
    return mapped;
  },
};
