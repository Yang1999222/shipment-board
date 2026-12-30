/**
 * TrackingMore v4 logistics provider.
 * Docs: https://www.trackingmore.com/api-docs
 *
 * Auth header: Tracking-Api-Key
 * Flow: get → if missing → detect courier → create → get again.
 * v2.61.1：包裹上填了承运商时，只认 TrackingMore 里这家的记录；
 * 没有（比如之前被自动识别成别家）就按这家再登记一次。查询成功但没数据也去登记。
 * v3.18.1：国内顺丰和顺丰国际算同一家，哪条有轨迹用哪条。国内顺丰登记要手机号后四位
 * （官方文档 Additional tracking fields：放在 tracking_postal_code 里），没填就按顺丰国际登记。
 */
import { trackingMoreCourier, trackingMoreFamily } from "./carrierCodes.mjs";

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

const codeOf = (row) => String(row?.courier_code || "").toLowerCase();

/** 有想要的承运商就只取那家的记录（同家的几个代码都算，有轨迹的先）；没指定就取第一条。 */
function pickRow(rows, family) {
  if (!family.length) return rows[0];
  const mine = family.map((code) => rows.find((r) => codeOf(r) === code)).filter(Boolean);
  return mine.find((r) => mapRow(r).ok) ?? mine[0];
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

async function createTracking(trackingNo, courierCode, apiKey, phoneTail) {
  const body = { tracking_number: String(trackingNo).trim() };
  if (courierCode) body.courier_code = courierCode;
  if (courierCode === "sf-express" && phoneTail) body.tracking_postal_code = phoneTail;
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

/** 这家要多填一项（邮编、手机号后四位）才给登记 */
const needsField = (created) => metaCode(created.json) === 4122;

/** 按顺丰国际查着、还没有轨迹：也可能是国内件，说明要填什么。 */
function sfNote(result, family, phoneTail) {
  if (result.ok || family[0] !== "sf-express" || result.carrier !== "sfb2c" || phoneTail) return result;
  return { ...result, message: `${result.message || ""}如果是国内顺丰，要先在「物流供应商」里填收件人手机号后四位。` };
}

export const trackingMoreProvider = {
  id: "trackingmore",
  name: "TrackingMore",
  async query(trackingNo, carrierHint, apiKey, creds = {}) {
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
    const family = trackingMoreFamily(want);
    // 只送后四位：填了整个号码也不多送
    const phoneTail = String(creds?.phoneTail || "").replace(/\D/g, "").slice(-4);
    let first = await getTracking(n, apiKey);
    const firstRows = first.res.ok ? rowsOf(first.json) : [];
    if (first.res.ok) {
      const row = pickRow(firstRows, family);
      const found = row && sfNote(mapRow(row, first.json), family, phoneTail);
      // 国际那条空着、手机号后四位也填了：国内的也登记一次
      if (found && (found.ok || want !== "sf-express" || codeOf(row) === want || !phoneTail)) return found;
      // 没有记录，或记录是别家的 → 往下登记
    } else if (!needsCreate(first.json)) {
      const msg =
        first.json?.meta?.message || first.text.slice(0, 200) || first.res.status;
      throw new Error(`TrackingMore ${first.res.status}: ${msg}`);
    }

    const wrong = want ? firstRows.map((r) => r?.courier_code).filter((c) => c && !family.includes(c)) : [];
    let courier = want || courierCodeOrOmit(carrierHint) || (await detectCourierCode(n, apiKey));
    let created = await createTracking(n, courier, apiKey, phoneTail);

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

    // 国内顺丰没有手机号后四位登记不了：按顺丰国际登记（已经有那条就直接用）
    if (needsField(created) && family[1]) {
      const has = firstRows.find((r) => codeOf(r) === family[1]);
      if (has) return sfNote(mapRow(has, first.json), family, "");
      courier = family[1];
      created = await createTracking(n, courier, apiKey);
    }
    if (needsField(created)) {
      return {
        ok: false,
        events: [],
        carrier: undefined,
        message: `TrackingMore 按 ${courier || "它认的那家"} 查，要多给一项（收件邮编或手机号后四位），看板里没有。把承运商写具体再查，比如「DPD 中国」「顺丰国际」。`,
        provider: "trackingmore",
        errorClass: "needs_info",
        raw: { create: created.json },
      };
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
    const row = pickRow(secondRows, family);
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
    return sfNote(mapped, family, phoneTail);
  },
};
