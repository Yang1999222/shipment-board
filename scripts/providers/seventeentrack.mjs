/**
 * 17TRACK v2.4 logistics provider.
 * Docs: https://api.17track.net/en/doc
 *
 * Auth header: 17token
 * Prefer getRealTimeTrackInfo for on-demand refresh (does not require prior register).
 *
 * v3.18.7 额度（官方文档 Authentication & Quotas）：「单号＋承运商」算一条登记，登记成一条花 1 个；
 * 同一个单号换一家再登记、用 changecarrier 换承运商，都再花 1 个。所以先问登记过没有，没登记过的才登记，
 * 登记时带上看板写着的承运商；以前登记成别家的不自动改。被拒的登记不花额度。
 */
import { seventeenTrackCarrier } from "./carrierCodes.mjs";

const BASE = "https://api.17track.net/track/v2.4";

/** 填错密钥时怎么办，写清楚去哪拿、填到哪、要保存。 */
const REFILL_KEY =
  "请到 17TRACK 后台的「设置」页复制完整的 Security Key，在看板「物流供应商 → 17TRACK」里重新粘贴，先点「保存」再测试。";

/** 整个账号都查不了的几种错（官方错误码表），换哪个单号都一样。 */
const ACCOUNT_ERRORS = {
  "-18010001":
    "17TRACK 的 IP 白名单里没有这台电脑。请到 17TRACK 后台的「设置」页，把现在的公网 IP 加进白名单。",
  "-18010002": `17TRACK 不认这个密钥。${REFILL_KEY}`,
  "-18010004": "17TRACK 账号被停用了，请登录 17TRACK 后台看原因。",
};

/**
 * v3.18.3 17TRACK 说这个账号用不了（密钥不对、IP 不在白名单、账号停用）时，
 * 返回一个写着怎么办的 Error（errorClass = auth）；别的情况返回 null。
 * 官方文档写的是 HTTP 401，回复里的 code 也可能是 401，两种都认。401 但错误码
 * 是别的（比如 -18019912 没开通实时接口）不算：登记后再查那条路可能还走得通。
 */
export function accountError17(status, json) {
  const first = json?.data?.errors?.[0];
  const code = String(first?.code ?? json?.code ?? "");
  const known = ACCOUNT_ERRORS[code];
  if (!known) {
    if (first?.code != null) return null;
    if (Number(status) !== 401 && Number(json?.code) !== 401) return null;
  }
  const said = String(first?.message || json?.message || json?.msg || "").trim();
  const text = known || `17TRACK 没让查。${REFILL_KEY}`;
  const err = new Error(said ? `${text}（17TRACK 原话：${said}）` : text);
  err.errorClass = "auth";
  return err;
}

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
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 不是 JSON：下面按状态码说 */
  }
  const denied = accountError17(res.status, json);
  if (denied) throw denied;
  if (!json) throw new Error(`17TRACK ${res.status}: ${text.slice(0, 200)}`);
  if (!res.ok) {
    const msg = json?.data?.errors?.[0]?.message || json?.message || json?.msg || text.slice(0, 200);
    throw new Error(`17TRACK ${res.status}: ${msg}`);
  }
  return json;
}

const payload = (number, code, tail) => ({ number, ...(code ? { carrier: code } : {}), ...(tail ? { phone_number_last_4: tail } : {}) });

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

/** 登记过了、17TRACK 还没取到轨迹 */
const NO_INFO_YET = -18019909;
/** 这个单号以前登记过 */
const ALREADY_REGISTERED = -18019901;
/** 还没登记 */
const NOT_REGISTERED = -18019902;
/** 要手机号后四位才给登记 */
const NEEDS_PHONE = -18010020;
/** 它自己认不出是哪家；代码不对；这家暂时登记不了：换另一种带法再试 */
const TRY_OTHER = new Set([-18019903, -18019910, -18019911]);

const refusal = (json) => json?.data?.rejected?.[0]?.error || json?.data?.errors?.[0];

/**
 * 登记一个没登记过的单号，成了就停。认得准的先带代码，认不准的先让 17TRACK 猜；猜不出、代码不对才换另一种。
 * 它说要手机号后四位、看板存过的，补上再试。返回没登记成的原因，登记成了是 null。
 */
async function register17(number, { code, sure, phone }, tail, apiKey) {
  const codes = !code ? [undefined] : sure ? [code, undefined] : [undefined, code];
  let sent = phone ? tail : "";
  let why = null;
  for (let i = 0; i < codes.length; i++) {
    const json = await post17("/register", apiKey, [payload(number, codes[i], sent)]);
    if (json?.data?.accepted?.length) return null;
    why = refusal(json) || { message: "17TRACK 没说原因" };
    if (Number(why.code) === NEEDS_PHONE && tail && !sent) {
      sent = tail;
      i -= 1;
    } else if (!TRY_OTHER.has(Number(why.code))) break;
  }
  return why;
}

/** 同一个单号可能登记着几家：先要有轨迹的，再要看板写着的那家 */
function bestRow(rows, code) {
  const score = (row) => (flattenEvents(row).length ? 2 : 0) + (code && Number(row?.carrier) === code ? 1 : 0);
  return rows.reduce((best, row) => (score(row) > score(best) ? row : best));
}

function parseAccepted(json, code) {
  const accepted = json?.data?.accepted || [];
  if (!accepted.length) {
    const rejected = json?.data?.rejected || [];
    const reason =
      rejected[0]?.error?.message ||
      rejected[0]?.message ||
      json?.data?.errors?.[0]?.message ||
      "17TRACK 暂无此单记录";
    const pending = Number(rejected[0]?.error?.code) === NO_INFO_YET;
    return { ok: false, pending, message: reason, events: [], raw: json };
  }
  const row = bestRow(accepted, code);
  const events = flattenEvents(row);
  return {
    ok: events.length > 0,
    pending: events.length === 0,
    carrier: pickCarrier(row),
    status: pickStatus(row),
    events,
    message: events.length
      ? undefined
      : "接口已连通，但还没有轨迹节点（可稍后重试）。",
    raw: row,
  };
}

/** 查一次。tail：看板存过的手机号后四位，没有是空的 */
async function lookUp(n, carrierHint, apiKey, tail) {
  // 直接写数字代码的照用
  const typed = Number(carrierHint);
  const carrier = Number.isInteger(typed) && typed > 0 ? { code: typed, sure: true, phone: false } : seventeenTrackCarrier(carrierHint, n);
  const code = carrier.sure ? carrier.code : undefined;
  let realtimeError = "";
  // 密钥、账号的问题换个接口也一样：哪一步问出来的都直接说，不再往下试、不附别的错。
  const denied = (err) =>
    err?.errorClass === "auth"
      ? { ok: false, events: [], carrier: carrierHint || undefined, message: err.message, errorClass: "auth" }
      : null;

  // 1) Realtime (no prior register required for most carriers)
  try {
    // Standard = recent cache (~3h), 1 quota; good for manual refresh
    const realtime = await post17("/getRealTimeTrackInfo", apiKey, [{ ...payload(n, code, carrier.phone ? tail : ""), cacheLevel: "Standard" }]);
    const { pending: _pending, ...parsed } = parseAccepted(realtime, carrier.code);
    if (parsed.ok) return parsed;
    // Keep trying the stored path when empty / rejected
    realtimeError = parsed.message || "";
  } catch (err) {
    const stop = denied(err);
    if (stop) return stop;
    realtimeError = err instanceof Error ? err.message : String(err);
  }

  // 2) 没开通实时接口的账号只有这条路：问登记过没有（不写承运商，登记成哪家的都算），没有才登记再问一次。
  // 刚登记的 17TRACK 要过一会儿才取到轨迹（一般几分钟内）。
  let justRegistered = false;
  try {
    const stored = () => post17("/gettrackinfo", apiKey, [{ number: n }]);
    let info = await stored();
    if (!info?.data?.accepted?.length && Number(refusal(info)?.code) === NOT_REGISTERED) {
      const why = await register17(n, carrier, tail, apiKey);
      if (Number(why?.code) === NEEDS_PHONE && !tail) {
        return {
          ok: false,
          events: [],
          errorClass: "needs_info",
          message: "17TRACK 查这家要收件人手机号后四位。到「物流供应商 → TrackingMore」填好「手机号后四位」并保存（17TRACK 也用它），再查一次。",
        };
      }
      if (why && Number(why.code) !== ALREADY_REGISTERED) return { ok: false, events: [], message: `17TRACK 没登记成这单：${why.message || why.code}` };
      justRegistered = !why;
      info = await stored();
    }
    const { pending, ...parsed } = parseAccepted(info, carrier.code);
    if (pending) {
      return {
        ...parsed,
        errorClass: "empty",
        message: justRegistered
          ? "17TRACK 刚登记这单，正在去承运商那边取轨迹，一般几分钟就好，过会儿再查一次。"
          : "17TRACK 登记了这单，还没取到轨迹。可能是刚发货、承运商还没录入，过会儿再查。",
      };
    }
    return { ...parsed, message: parsed.message || (realtimeError && !parsed.ok ? `实时查询未果：${realtimeError}` : undefined) };
  } catch (err) {
    const stop = denied(err);
    if (stop) return stop;
    return {
      ok: false,
      events: [],
      carrier: carrierHint || undefined,
      message: [err instanceof Error ? err.message : String(err), realtimeError ? `（实时：${realtimeError}）` : ""].filter(Boolean).join(" "),
    };
  }
}

export const seventeenTrackProvider = {
  id: "17track",
  name: "17TRACK",
  async query(trackingNo, carrierHint, apiKey, creds = {}) {
    const n = String(trackingNo || "").trim();
    if (!n) return { ok: false, events: [], message: "缺少运单号", provider: "17track" };
    if (!apiKey) return { ok: false, events: [], message: "缺少 SEVENTEENTRACK_API_KEY", provider: "17track" };
    const tail = /^\d{4}$/.test(creds?.phoneTail || "") ? creds.phoneTail : "";
    const { raw, ...result } = await lookUp(n, carrierHint, apiKey, tail);
    // 17TRACK 的报错会把填的值原样写出来：手机尾号不带出去
    const message = tail && result.message ? result.message.replaceAll(tail, "****") : result.message;
    return { ...result, message, ...(raw && !tail ? { raw } : {}), provider: "17track" };
  },
};
