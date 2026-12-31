/**
 * 17TRACK v2.4 logistics provider.
 * Docs: https://api.17track.net/en/doc
 *
 * Auth header: 17token
 * Prefer getRealTimeTrackInfo for on-demand refresh (does not require prior register).
 */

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

/** 登记过了、17TRACK 还没取到轨迹 */
const NO_INFO_YET = -18019909;
/** 这个单号以前登记过 */
const ALREADY_REGISTERED = -18019901;

function parseAccepted(json) {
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
  const row = accepted[0];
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
    // 密钥、账号的问题换个接口也一样：哪一步问出来的都直接说，不再往下试、不附别的错。
    const denied = (err) =>
      err?.errorClass === "auth"
        ? {
            ok: false,
            events: [],
            carrier: carrierHint || undefined,
            message: err.message,
            errorClass: "auth",
            provider: "17track",
          }
        : null;

    // 1) Realtime (no prior register required for most carriers)
    try {
      const realtime = await post17(
        "/getRealTimeTrackInfo",
        apiKey,
        buildPayload(n, carrierHint, true),
      );
      const { pending: _pending, ...parsed } = parseAccepted(realtime);
      if (parsed.ok) {
        return { ...parsed, provider: "17track" };
      }
      // Keep trying register path when empty / rejected
      realtimeError = parsed.message || "";
    } catch (err) {
      const stop = denied(err);
      if (stop) return stop;
      realtimeError = err instanceof Error ? err.message : String(err);
    }

    // 2) Register then fetch stored track info. 没开通实时接口的账号只有这条路：
    // 第一次查的单号，17TRACK 登记后要过一会儿才取到轨迹（一般几分钟内）。
    let justRegistered = false;
    let registerError = "";
    try {
      const reg = await post17("/register", apiKey, buildPayload(n, carrierHint, false));
      justRegistered = Boolean(reg?.data?.accepted?.length);
      const refused = reg?.data?.rejected?.[0]?.error || reg?.data?.errors?.[0];
      if (refused && Number(refused.code) !== ALREADY_REGISTERED) registerError = String(refused.message || "");
    } catch (err) {
      const stop = denied(err);
      if (stop) return stop;
      // already registered is fine
    }

    try {
      const info = await post17(
        "/gettrackinfo",
        apiKey,
        buildPayload(n, carrierHint, false),
      );
      const { pending, ...parsed } = parseAccepted(info);
      if (pending) {
        return {
          ...parsed,
          provider: "17track",
          errorClass: "empty",
          message: justRegistered
            ? "17TRACK 刚登记这单，正在去承运商那边取轨迹，一般几分钟就好，过会儿再查一次。"
            : "17TRACK 登记了这单，还没取到轨迹。可能是刚发货、承运商还没录入，过会儿再查。",
        };
      }
      if (!parsed.ok && registerError) {
        return { ...parsed, provider: "17track", message: `17TRACK 没登记成这单：${registerError}` };
      }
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
      const stop = denied(err);
      if (stop) return stop;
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
