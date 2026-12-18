/**
 * 快递100 realtime query provider (enterprise poll/query.do).
 * Docs: https://api.kuaidi100.com/document/5f0ffb5ebc8da837cbd8aefc
 *
 * Credentials (server-only):
 * - KUAIDI100_CUSTOMER
 * - KUAIDI100_KEY
 * Optional: KUAIDI100_PHONE (SF / ZTO may require phone digits)
 *
 * Auth: sign = MD5(param + key + customer).toUpperCase()
 */

import { createHash } from "node:crypto";

const QUERY_URL = "https://poll.kuaidi100.com/poll/query.do";
const AUTO_URL = "https://www.kuaidi100.com/autonumber/auto";

const STATE_LABEL = {
  "0": "在途",
  "1": "揽收",
  "2": "疑难",
  "3": "签收",
  "4": "退签",
  "5": "派件",
  "8": "清关",
  "14": "拒签",
};

function md5Upper(s) {
  return createHash("md5").update(s, "utf8").digest("hex").toUpperCase();
}

/** Values from the settings page (creds) win; .env fills the gaps. */
function credentials(creds = {}) {
  const customer = String(creds.customer || process.env.KUAIDI100_CUSTOMER || "").trim();
  const key = String(creds.key || process.env.KUAIDI100_KEY || "").trim();
  const phone = String(creds.phone || process.env.KUAIDI100_PHONE || "").trim();
  return { customer, key, phone, ok: Boolean(customer && key) };
}

function courierCodeOrOmit(carrierHint) {
  const hint = String(carrierHint || "").trim().toLowerCase();
  if (!hint) return "";
  // 快递100 com codes: yuantong / shunfeng / zhongtong …
  if (!/^[a-z][a-z0-9_-]{1,30}$/.test(hint)) return "";
  if (["unknown", "mockcarrier", "other", "dhl", "ups", "fedex"].includes(hint)) {
    return "";
  }
  // common aliases
  if (hint === "sf" || hint === "sf-express") return "shunfeng";
  if (hint === "yt" || hint === "yto") return "yuantong";
  if (hint === "zt" || hint === "zto") return "zhongtong";
  if (hint === "sto") return "shentong";
  if (hint === "yd" || hint === "yunda") return "yunda";
  return hint;
}

async function detectCom(trackingNo, key) {
  const url = `${AUTO_URL}?num=${encodeURIComponent(trackingNo)}&key=${encodeURIComponent(key)}`;
  const res = await fetch(url);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { com: "", raw: text.slice(0, 200) };
  }
  const list = Array.isArray(json) ? json : [];
  const com = list[0]?.comCode || list[0]?.com || "";
  return { com: String(com || "").trim().toLowerCase(), raw: json };
}

function mapState(state) {
  const key = String(state ?? "");
  return STATE_LABEL[key] || (key ? `状态${key}` : undefined);
}

function mapResult(json) {
  const rows = Array.isArray(json?.data) ? json.data : [];
  const events = rows
    .map((e) => ({
      time: e.ftime || e.time || "",
      description: e.context || e.status || "",
      location: e.location || e.areaName || "",
    }))
    .filter((e) => e.description);

  return {
    ok: events.length > 0,
    carrier: json?.com || undefined,
    status: mapState(json?.state) || (json?.ischeck === "1" ? "签收" : undefined),
    events,
    message: events.length
      ? undefined
      : "接口已连通，但还没有轨迹节点。",
    provider: "kuaidi100",
    raw: json,
  };
}

function classifyReturnCode(json) {
  const code = Number(json?.returnCode ?? json?.status ?? json?.result);
  const message = String(json?.message || json?.msg || "");
  if (code === 200 || String(json?.status) === "200") return null;
  if (code === 503 || /签名|sign/i.test(message)) {
    return { status: 401, message: message || "验证签名失败" };
  }
  if (code === 504 || code === 601 || /频繁|过期|单量|额度/i.test(message)) {
    return { status: 429, message: message || "额度或限流" };
  }
  if (code === 500 || /无结果|找不到|不支持/i.test(message) || code === 400 || code === 401) {
    return { status: 404, message: message || "暂无此单" };
  }
  if (code === 408) {
    return { status: 400, message: message || "电话校验失败" };
  }
  return {
    status: Number.isFinite(code) ? code : 502,
    message: message || "快递100 查询失败",
  };
}

export const kuaidi100Provider = {
  id: "kuaidi100",
  name: "快递100",
  async query(trackingNo, carrierHint, _apiKey, creds = {}) {
    const n = String(trackingNo || "").trim();
    if (!n) {
      return {
        ok: false,
        events: [],
        message: "缺少运单号",
        provider: "kuaidi100",
      };
    }

    const { customer, key, phone, ok } = credentials(creds);
    if (!ok) {
      return {
        ok: false,
        events: [],
        message: "缺少 KUAIDI100_CUSTOMER / KUAIDI100_KEY",
        provider: "kuaidi100",
      };
    }

    let com = courierCodeOrOmit(carrierHint);
    let detectRaw;
    if (!com) {
      const detected = await detectCom(n, key);
      com = detected.com;
      detectRaw = detected.raw;
    }

    const paramObj = {
      com: com || "",
      num: n,
      resultv2: "1",
      show: "0",
      order: "desc",
    };
    if (phone) paramObj.phone = phone;

    const param = JSON.stringify(paramObj);
    const sign = md5Upper(param + key + customer);
    const body = new URLSearchParams({
      customer,
      sign,
      param,
    });

    const res = await fetch(QUERY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`Kuaidi100 ${res.status}: ${text.slice(0, 200)}`);
    }

    if (!res.ok) {
      throw new Error(
        `Kuaidi100 ${res.status}: ${json?.message || text.slice(0, 200)}`,
      );
    }

    // Success payloads usually have status/returnCode "200" and data[].
    const bad = classifyReturnCode(json);
    const hasData = Array.isArray(json?.data) && json.data.length > 0;
    if (bad && !hasData) {
      throw new Error(`Kuaidi100 ${bad.status}: ${bad.message}`);
    }

    const mapped = mapResult(json);
    if (!mapped.carrier && com) mapped.carrier = com;
    if (detectRaw) {
      mapped.raw = { ...(mapped.raw || {}), detect: detectRaw };
    }
    return mapped;
  },
};

export function kuaidi100Configured() {
  return credentials().ok;
}

/** Exported for unit tests. */
export function signKuaidi100Param(param, key, customer) {
  return md5Upper(String(param) + String(key) + String(customer));
}
