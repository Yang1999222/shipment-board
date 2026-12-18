/**
 * 顺丰 丰桥 / 顺丰开放平台 direct route query (EXP_RECE_SEARCH_ROUTES).
 * Docs: https://open.sf-express.com/
 *
 * POST form to /std/service with partnerID, requestID, serviceCode,
 * timestamp, msgData (JSON) and
 *   msgDigest = Base64( MD5_bytes( URLEncode(msgData + timestamp + checkWord) ) )
 * where URLEncode is Java's URLEncoder (UTF-8, space → "+").
 *
 * Only SF waybills. Querying a waybill that is not the account's own needs
 * the last 4 digits of the sender's or receiver's phone (checkPhoneNo).
 */
import { createHash, randomUUID } from "node:crypto";

const HOSTS = {
  prod: "https://sfapi.sf-express.com/std/service",
  sandbox: "https://sfapi-sbox.sf-express.com/std/service",
};

/** java.net.URLEncoder.encode(s, "UTF-8"). */
export function javaUrlEncode(s) {
  return encodeURIComponent(String(s))
    .replace(/%20/g, "+")
    .replace(/[!'()~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function sfMsgDigest(msgData, timestamp, checkWord) {
  const md5 = createHash("md5")
    .update(javaUrlEncode(String(msgData) + String(timestamp) + String(checkWord)), "utf8")
    .digest();
  return md5.toString("base64");
}

export function isSfWaybill(trackingNo) {
  return /^(SF)?\d{12,15}$/i.test(String(trackingNo || "").trim());
}

/** apiResultCode → an error the classifier can sort (auth / quota / upstream). */
function apiError(json) {
  const code = String(json?.apiResultCode || "");
  const msg = String(json?.apiErrorMsg || "未知错误");
  if (["A1003", "A1004", "A1006", "A1008"].includes(code)) {
    return new Error(`SF 401: 鉴权失败（${code}）：${msg}`);
  }
  if (code === "A1005") return new Error(`SF 429: 流量受控（${code}）：${msg}`);
  if (code === "A1001" || code === "A1002") return new Error(`SF 400: ${msg}（${code}）`);
  return new Error(`SF 502: ${msg}（${code || "无返回码"}）`);
}

async function callRoutes(creds, trackingNo) {
  const msgData = JSON.stringify({
    language: "zh-CN",
    trackingType: "1",
    trackingNumber: [trackingNo],
    methodType: "1",
    ...(creds.phoneTail ? { checkPhoneNo: creds.phoneTail } : {}),
  });
  const timestamp = String(Date.now());
  const body = new URLSearchParams({
    partnerID: creds.partnerId,
    requestID: randomUUID(),
    serviceCode: "EXP_RECE_SEARCH_ROUTES",
    timestamp,
    msgDigest: sfMsgDigest(msgData, timestamp, creds.checkWord),
    msgData,
  });
  const res = await fetch(creds.env === "sandbox" ? HOSTS.sandbox : HOSTS.prod, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`SF ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new Error(`SF ${res.status}: ${json?.apiErrorMsg || text.slice(0, 200)}`);
  if (json?.apiResultCode !== "A1000") throw apiError(json);
  let data = json.apiResultData;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      data = {};
    }
  }
  return { json, data: data || {} };
}

export function mapSfRoutes(data, trackingNo, raw) {
  const resp =
    (data?.msgData?.routeResps || []).find(
      (r) => String(r.mailNo || "").toUpperCase() === String(trackingNo).toUpperCase(),
    ) || data?.msgData?.routeResps?.[0];
  const events = (resp?.routes || [])
    .map((r) => ({
      time: r.acceptTime || "",
      description: r.remark || "",
      location: r.acceptAddress || "",
    }))
    .filter((e) => e.description)
    .sort((a, b) => String(b.time).localeCompare(String(a.time)));
  if (data?.success === false && !events.length) {
    return {
      ok: false,
      events: [],
      carrier: "顺丰",
      message: `顺丰：${data.errorMsg || data.errorCode || "查询失败"}`,
      provider: "sfexpress",
      raw,
    };
  }
  return {
    ok: events.length > 0,
    carrier: "顺丰",
    status: events[0]?.description,
    events,
    message: events.length
      ? undefined
      : "接口已连通，但还没有路由。查别人寄的单需在设置里填手机号后四位。",
    provider: "sfexpress",
    raw,
  };
}

export const sfExpressProvider = {
  id: "sfexpress",
  name: "顺丰（丰桥直连）",
  async query(trackingNo, _carrierHint, _apiKey, creds = {}) {
    const n = String(trackingNo || "").trim().toUpperCase();
    if (!n) return { ok: false, events: [], message: "缺少运单号", provider: "sfexpress" };
    if (!creds.partnerId || !creds.checkWord) {
      return { ok: false, events: [], message: "未配置顺丰 顾客编码 / 校验码", provider: "sfexpress" };
    }
    if (!isSfWaybill(n)) {
      return {
        ok: false,
        events: [],
        message: "运单号无效：顺丰直连只能查顺丰单号（SF 开头或 12–15 位数字）。",
        provider: "sfexpress",
      };
    }
    const { json, data } = await callRoutes(creds, n);
    return mapSfRoutes(data, n, json);
  },
  /** Key check: a signed route query; A1000 means partner + checkWord are right. */
  async ping(_apiKey, creds = {}) {
    await callRoutes(creds, "SF1234567890123");
    return { ok: true, message: "签名校验通过，顾客编码和校验码有效。" };
  },
};
