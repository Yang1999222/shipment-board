import { boardFetch } from "./boardFetch.ts";
import { UPS_USPS_CARRIER, isUspsImpb } from "../domain/uspsImpb.ts";
/** 承运商识别与官方 / 聚合查询链接（不伪造官方进度） */

export type CarrierGuess = {
  id: string;
  name: string;
  confidence: "high" | "medium" | "low";
};

/**
 * v2.48.0 12 位纯数字：ヤマト運輸（黑猫）和 FedEx 都用。看校验位分：
 * 黑猫 = 前 11 位 mod 7；FedEx = 前 11 位从右往左乘 1、3、7 循环，和 mod 11（10 算 0）。
 * 只有黑猫对得上 → 黑猫；否则仍按 FedEx（两个都对或都不对时保持以前的判断）。
 */
export function yamatoCheckOk(n: string): boolean {
  if (!/^\d{12}$/.test(n)) return false;
  return Number(n.slice(0, 11)) % 7 === Number(n[11]);
}

export function fedex12CheckOk(n: string): boolean {
  if (!/^\d{12}$/.test(n)) return false;
  const w = [1, 3, 7];
  let sum = 0;
  const head = n.slice(0, 11);
  for (let i = 0; i < 11; i++) sum += Number(head[10 - i]) * w[i % 3];
  return (sum % 11) % 10 === Number(n[11]);
}

const CARRIERS: {
  id: string;
  name: string;
  test: (n: string) => boolean;
  confidence: CarrierGuess["confidence"];
  trackUrl: (n: string) => string;
}[] = [
  {
    id: "dhl",
    name: "DHL",
    confidence: "high",
    test: (n) => /^\d{10,11}$/.test(n),
    trackUrl: (n) =>
      `https://www.dhl.com/cn-zh/home/tracking.html?tracking-id=${encodeURIComponent(n)}&submit=1`,
  },
  {
    id: "ups",
    name: "UPS",
    confidence: "high",
    test: (n) => /^1Z[0-9A-Z]{16}$/i.test(n),
    trackUrl: (n) =>
      `https://www.ups.com/track?loc=zh_CN&tracknum=${encodeURIComponent(n)}`,
  },
  {
    // v2.34.1 UPS Ground Saver（原 SurePost）: USPS barcode number, USPS delivers.
    id: "ups-usps",
    name: UPS_USPS_CARRIER,
    confidence: "medium",
    test: (n) => isUspsImpb(n),
    trackUrl: (n) =>
      `https://www.ups.com/track?loc=zh_CN&tracknum=${encodeURIComponent(n)}`,
  },
  {
    // v2.48.0 12 位纯数字、黑猫校验位对得上而 FedEx 的不对 → 黑猫（要排在 FedEx 前面）
    id: "yamato",
    name: "ヤマト運輸",
    confidence: "high",
    test: (n) => yamatoCheckOk(n) && !fedex12CheckOk(n),
    trackUrl: (n) => `https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01=${encodeURIComponent(n)}`,
  },
  {
    id: "fedex",
    name: "FedEx",
    confidence: "medium",
    test: (n) => /^\d{12}$|^\d{15}$/.test(n),
    trackUrl: (n) =>
      `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(n)}`,
  },
  {
    id: "sf",
    name: "顺丰",
    confidence: "high",
    test: (n) => /^SF\d{10,15}$/i.test(n) || /^SF[A-Z0-9]+$/i.test(n),
    trackUrl: (n) =>
      `https://www.sf-express.com/chn/sc/waybill/waybill-detail/?waybillNo=${encodeURIComponent(n)}`,
  },
  {
    id: "yamato",
    name: "ヤマト運輸",
    confidence: "high",
    test: (n) => /^\d{4}-?\d{4}-?\d{4}$/.test(n),
    trackUrl: (n) =>
      `https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01=${encodeURIComponent(n.replace(/-/g, ""))}`,
  },
  {
    id: "ecms",
    name: "ECMS",
    confidence: "high",
    test: (n) => /^ESECMJ\d+/i.test(n),
    trackUrl: (n) =>
      `https://www.ecmsglobal.com/zh-CN/tracking.html?number=${encodeURIComponent(n)}`,
  },
  {
    id: "china-post",
    name: "中国邮政 / EMS",
    confidence: "medium",
    test: (n) => /^[A-Z]{2}\d{9}[A-Z]{2}$/i.test(n),
    trackUrl: (n) =>
      `https://www.ems.com.cn/queryListOut?mailNum=${encodeURIComponent(n)}`,
  },
];

export function normalizeTrackingNo(raw: string): string {
  return raw.trim().replace(/\s+/g, "").toUpperCase();
}

export function guessCarrier(trackingNo: string): CarrierGuess | null {
  const n = normalizeTrackingNo(trackingNo);
  if (!n) return null;
  for (const c of CARRIERS) {
    if (c.test(n)) {
      return { id: c.id, name: c.name, confidence: c.confidence };
    }
  }
  return null;
}

export function carrierOfficialUrl(
  trackingNo: string,
  carrierHint?: string,
): string | null {
  const n = normalizeTrackingNo(trackingNo);
  if (!n) return null;
  const hint = (carrierHint || "").toLowerCase();
  if (hint) {
    const byHint = CARRIERS.find(
      (c) =>
        hint.includes(c.id) ||
        hint.includes(c.name.toLowerCase()) ||
        (c.id === "sf" && hint.includes("顺丰")) ||
        (c.id === "yamato" && (hint.includes("yamato") || hint.includes("ヤマト"))),
    );
    if (byHint) return byHint.trackUrl(n);
  }
  const guessed = guessCarrier(n);
  if (!guessed) return null;
  const c = CARRIERS.find((x) => x.id === guessed.id);
  return c ? c.trackUrl(n) : null;
}

/** 17TRACK 聚合查询（多数国际单号可用） */
export function seventeenTrackUrl(trackingNo: string): string {
  const n = normalizeTrackingNo(trackingNo);
  return `https://t.17track.net/zh-cn#nums=${encodeURIComponent(n)}`;
}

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
