/**
 * 快递鸟 (KDNiao) instant query.
 * Docs: https://www.kdniao.com/api-track
 *
 * POST form to EbusinessOrderHandle.aspx with
 *   RequestData = JSON text, EBusinessID, RequestType, DataType=2,
 *   DataSign    = Base64( md5_hex_lowercase(RequestData + AppKey) )
 * (the form encoding supplies the final URL-encode step of the spec).
 * The JSON is sent exactly as signed: no spaces, so both sides hash the
 * same bytes.
 *
 * RequestType: 1002 即时查询（标准版）, 8001 即时查询（增值版）, 8002 快递查询.
 * Which one works depends on the plan opened in the 快递鸟 console, so it is
 * a setting. 2002 单号识别 detects the carrier and also serves as key check.
 */
import { createHash } from "node:crypto";

const URL_ = "https://api.kdniao.com/Ebusiness/EbusinessOrderHandle.aspx";
export const KDNIAO_REQUEST_TYPES = ["1002", "8001", "8002"];

export function kdniaoDataSign(requestData, appKey) {
  const hex = createHash("md5").update(String(requestData) + String(appKey), "utf8").digest("hex");
  return Buffer.from(hex, "utf8").toString("base64");
}

/** 快递鸟 ShipperCode for carrier names the board already knows. */
const CODES = [
  [/^sf$|sf-express|顺丰/i, "SF"],
  [/yto|圆通/i, "YTO"],
  [/zto|中通/i, "ZTO"],
  [/^sto$|申通/i, "STO"],
  [/yunda|^yd$|韵达/i, "YD"],
  [/^jd$|京东/i, "JD"],
  [/^ems$|china-ems/i, "EMS"],
  [/邮政|chinapost|china-post/i, "YZPY"],
  [/百世|best|htky/i, "HTKY"],
  [/德邦|deppon|^dbl$/i, "DBL"],
  [/极兔|j&t|jtsd|jtexpress/i, "JTSD"],
  [/宅急送|zjs/i, "ZJS"],
];

export function kdniaoShipperCode(carrierHint) {
  const hint = String(carrierHint || "").trim();
  if (!hint) return "";
  if (/^[A-Z]{2,6}$/.test(hint)) return hint;
  for (const [re, code] of CODES) if (re.test(hint)) return code;
  return "";
}

async function post(creds, requestType, data) {
  const requestData = JSON.stringify(data);
  const body = new URLSearchParams({
    RequestData: requestData,
    EBusinessID: creds.ebusinessId,
    RequestType: requestType,
    DataSign: kdniaoDataSign(requestData, creds.apiKey),
    DataType: "2",
  });
  const res = await fetch(URL_, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
    body,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Kdniao ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new Error(`Kdniao ${res.status}: ${json?.Reason || text.slice(0, 200)}`);
  return json;
}

/** Turn a failed response's Reason into an error the classifier understands. */
function reasonError(json) {
  const reason = String(json?.Reason || json?.ResultCode || "未知原因");
  if (/签名|授权|用户|EBusinessID|商户|鉴权/i.test(reason)) {
    return new Error(`Kdniao 401: 鉴权失败：${reason}`);
  }
  if (/套餐|次数|余额|额度|超出|频繁/i.test(reason)) {
    return new Error(`Kdniao 429: 额度不足：${reason}`);
  }
  return new Error(`Kdniao 400: ${reason}`);
}

const STATES = { 0: "暂无轨迹", 1: "已揽收", 2: "在途中", 3: "已签收", 4: "问题件", 5: "转寄", 6: "清关" };

export function mapKdniaoResult(json, shipperCode) {
  const events = (json?.Traces || [])
    .map((t) => ({
      time: t.AcceptTime || "",
      description: t.AcceptStation || t.Remark || "",
      location: t.Location || "",
    }))
    .filter((e) => e.description)
    .sort((a, b) => String(b.time).localeCompare(String(a.time)));
  return {
    ok: events.length > 0,
    carrier: json?.ShipperCode || shipperCode || undefined,
    status: STATES[json?.State] || (json?.State != null ? String(json.State) : undefined),
    events,
    message: events.length ? undefined : json?.Reason || "接口已连通，但还没有轨迹节点。",
    provider: "kdniao",
    raw: json,
  };
}

async function detectShipper(creds, trackingNo) {
  const json = await post(creds, "2002", { LogisticCode: trackingNo });
  if (json?.Success === false && !json?.Shippers?.length) throw reasonError(json);
  return String(json?.Shippers?.[0]?.ShipperCode || "");
}

export const kdniaoProvider = {
  id: "kdniao",
  name: "快递鸟",
  async query(trackingNo, carrierHint, _apiKey, creds = {}) {
    const n = String(trackingNo || "").trim();
    if (!n) return { ok: false, events: [], message: "缺少运单号", provider: "kdniao" };
    if (!creds.ebusinessId || !creds.apiKey) {
      return { ok: false, events: [], message: "未配置快递鸟 EBusinessID / ApiKey", provider: "kdniao" };
    }
    let code = kdniaoShipperCode(carrierHint);
    if (!code) code = await detectShipper(creds, n);
    if (!code) {
      return { ok: false, events: [], message: "快递鸟识别不出承运商，运单号无效或暂不支持。", provider: "kdniao" };
    }
    const data = { OrderCode: "", ShipperCode: code, LogisticCode: n };
    // 顺丰 / 中通 等要求收件或寄件人手机号后四位。
    if (creds.phoneTail) data.CustomerName = creds.phoneTail;
    const requestType = KDNIAO_REQUEST_TYPES.includes(creds.requestType) ? creds.requestType : "1002";
    const json = await post(creds, requestType, data);
    if (json?.Success === false && !(json?.Traces || []).length) {
      // "暂无轨迹信息" with Success=false still means the key works.
      // Only "no trace yet" wording; "没有可用套餐" (no plan) must stay an error.
      if (/暂无(轨迹|物流)|没有(轨迹|物流)|无轨迹/.test(String(json?.Reason || ""))) {
        return mapKdniaoResult(json, code);
      }
      throw reasonError(json);
    }
    return mapKdniaoResult(json, code);
  },
  /** Key check: 单号识别 (2002) signs like a query but uses no query quota. */
  async ping(_apiKey, creds = {}) {
    const json = await post(creds, "2002", { LogisticCode: "SF1234567890123" });
    if (json?.Success === false && !json?.Shippers?.length) throw reasonError(json);
    return { ok: true, message: "签名校验通过，密钥有效。" };
  },
};
