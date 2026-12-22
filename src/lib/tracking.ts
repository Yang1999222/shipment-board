import { boardFetch } from "./boardFetch.ts";

import { carrierOfficialUrl, guessCarrier, normalizeTrackingNo, seventeenTrackUrl } from "../../shared/domain/tracking.ts";

/** 运单号规则在 shared/domain/tracking.ts；这里转出，页面照旧从本文件引用。 */
export {
  carrierOfficialUrl,
  fedex12CheckOk,
  guessCarrier,
  normalizeTrackingNo,
  seventeenTrackUrl,
  yamatoCheckOk,
  type CarrierGuess,
} from "../../shared/domain/tracking.ts";

export type TrackEvent = {
  time: string;
  description: string;
  location?: string;
};

export type TrackQueryResult = {
  ok: boolean;
  trackingNo: string;
  carrier?: string;
  status?: string;
  events: TrackEvent[];
  source: "api" | "unavailable" | "mock" | "trackingmore" | string;
  provider?: string;
  queriedAt?: string;
  message?: string;
  links: { label: string; href: string }[];
};

export type ProviderStatus = {
  ok: boolean;
  activeProvider: string;
  activeProviderName: string;
  hasCredentials: boolean;
  warning?: string;
  note?: string;
  configuredEnv?: {
    TRACK_PROVIDER?: string;
    TRACKINGMORE_API_KEY?: { present: boolean; hint?: string };
  };
};

export async function fetchProviderStatus(): Promise<ProviderStatus | null> {
  try {
    const res = await boardFetch("/api/track/providers");
    if (!res.ok) return null;
    return (await res.json()) as ProviderStatus;
  } catch {
    return null;
  }
}

export async function queryTracking(
  trackingNo: string,
  carrierHint?: string,
): Promise<TrackQueryResult> {
  const n = normalizeTrackingNo(trackingNo);
  const links: { label: string; href: string }[] = [
    { label: "17TRACK 查询", href: seventeenTrackUrl(n) },
  ];
  const official = carrierOfficialUrl(n, carrierHint);
  const guess = guessCarrier(n);
  if (official) {
    links.unshift({
      label: `${guess?.name || carrierHint || "承运商"}官网`,
      href: official,
    });
  }

  try {
    const params = new URLSearchParams({ no: n });
    if (carrierHint) params.set("carrier", carrierHint);
    const res = await boardFetch(`/api/track?${params.toString()}`);
    if (!res.ok) {
      const text = await res.text();
      return {
        ok: false,
        trackingNo: n,
        carrier: guess?.name || carrierHint,
        events: [],
        source: "unavailable",
        message: text || `查询接口返回 ${res.status}`,
        links,
      };
    }
    const data = (await res.json()) as TrackQueryResult;
    return {
      ...data,
      trackingNo: n,
      links: data.links?.length ? data.links : links,
    };
  } catch {
    return {
      ok: false,
      trackingNo: n,
      carrier: guess?.name || carrierHint,
      events: [],
      source: "unavailable",
      message: "无法连接查询接口，可先用下方外链查看。",
      links,
    };
  }
}
