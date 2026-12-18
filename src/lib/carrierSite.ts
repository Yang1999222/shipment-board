/**
 * 「去承运商官网查询」（v2.2.0，运单详情顶部）：按承运商名字找官网查件页，
 * 能带上单号的直接带上；认不出的承运商用 17TRACK 通用查询页。
 * 只在用户点按钮时打开新标签页，看板本身不会把单号发给任何网站。
 */
export type CarrierSite = { label: string; url: string };

type Rule = { test: RegExp; label: string; url: (no: string) => string };

const q = encodeURIComponent;

const RULES: Rule[] = [
  { test: /\bups\b/i, label: "UPS 官网", url: (n) => `https://www.ups.com/track?tracknum=${q(n)}` },
  { test: /fedex/i, label: "FedEx 官网", url: (n) => `https://www.fedex.com/fedextrack/?trknbr=${q(n)}` },
  { test: /\busps\b/i, label: "USPS 官网", url: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${q(n)}` },
  {
    test: /\bdhl\b/i,
    label: "DHL 官网",
    url: (n) => `https://www.dhl.com/global-en/home/tracking/tracking-express.html?tracking-id=${q(n)}`,
  },
  {
    test: /japan\s*post|日本郵便|日本邮政|ゆうパック|\bems\b/i,
    label: "日本邮政官网",
    url: (n) => `https://trackings.post.japanpost.jp/services/srv/search/?requestNo1=${q(n)}&locale=ja`,
  },
  {
    // v2.48.0 ヤマト運輸（黑猫宅急便）
    test: /yamato|ヤマト|クロネコ|黑猫|宅急便/i,
    label: "ヤマト運輸官网",
    url: (n) => `https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01=${q(n.replace(/-/g, ""))}`,
  },
  {
    test: /\bsf\b|顺丰|順豐/i,
    label: "顺丰官网",
    url: (n) => `https://www.sf-express.com/chn/sc/waybill/waybill-detail/${q(n)}`,
  },
];

/** 运单号 → 查件页；没有单号返回 null。 */
export function carrierSite(carrier: string | null | undefined, trackingNo: string | null | undefined): CarrierSite | null {
  const no = (trackingNo || "").trim();
  if (!no) return null;
  const name = carrier || "";
  for (const r of RULES) {
    if (r.test.test(name)) return { label: r.label, url: r.url(no) };
  }
  return { label: "17TRACK", url: `https://t.17track.net/zh-cn#nums=${q(no)}` };
}
