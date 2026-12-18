/** 与 src/lib/tracking.ts 对齐的 Node 侧承运商辅助（供 Vite 中间件使用） */

function isUspsImpb(raw) {
  let d = String(raw || "").replace(/[\s-]/g, "");
  if (!/^\d{22,34}$/.test(d)) return false;
  if (/^420\d{5}9[2-5]\d{20}(\d{4})?$/.test(d)) d = d.slice(8);
  else if (/^420\d{9}9[2-5]\d{20}(\d{4})?$/.test(d)) d = d.slice(12);
  if (!/^9[2-5]\d{20}(\d{4})?$/.test(d)) return false;
  let sum = 0;
  const body = d.slice(0, -1);
  for (let i = 0; i < body.length; i++) sum += (body.charCodeAt(body.length - 1 - i) - 48) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(d[d.length - 1]);
}

/**
 * v2.48.0 12 位纯数字：ヤマト運輸（黑猫）和 FedEx 都用。看校验位分：
 * 黑猫 = 前 11 位 mod 7；FedEx = 前 11 位从右往左乘 1、3、7 循环，和 mod 11（10 算 0）。
 * 只有黑猫对得上 → 黑猫；否则仍按 FedEx（两个都对或都不对时保持以前的判断）。
 */
export function yamatoCheckOk(n) {
  if (!/^\d{12}$/.test(n)) return false;
  return Number(n.slice(0, 11)) % 7 === Number(n[11]);
}

export function fedex12CheckOk(n) {
  if (!/^\d{12}$/.test(n)) return false;
  const w = [1, 3, 7];
  let sum = 0;
  const head = n.slice(0, 11);
  for (let i = 0; i < 11; i++) sum += Number(head[10 - i]) * w[i % 3];
  return (sum % 11) % 10 === Number(n[11]);
}

const CARRIERS = [
  {
    id: "dhl",
    name: "DHL",
    test: (n) => /^\d{10,11}$/.test(n),
    trackUrl: (n) =>
      `https://www.dhl.com/cn-zh/home/tracking.html?tracking-id=${encodeURIComponent(n)}&submit=1`,
  },
  {
    id: "ups",
    name: "UPS",
    test: (n) => /^1Z[0-9A-Z]{16}$/i.test(n),
    trackUrl: (n) =>
      `https://www.ups.com/track?loc=zh_CN&tracknum=${encodeURIComponent(n)}`,
  },
  {
    // v2.34.1 UPS Ground Saver（原 SurePost）: USPS barcode number (mirror of src/domain/uspsImpb.ts).
    id: "ups-usps",
    name: "UPS（USPS 派送）",
    test: (n) => isUspsImpb(n),
    trackUrl: (n) =>
      `https://www.ups.com/track?loc=zh_CN&tracknum=${encodeURIComponent(n)}`,
  },
  {
    // v2.48.0 12 位纯数字、黑猫校验位对得上而 FedEx 的不对 → 黑猫（要排在 FedEx 前面）
    id: "yamato",
    name: "ヤマト運輸",
    test: (n) => yamatoCheckOk(n) && !fedex12CheckOk(n),
    trackUrl: (n) => `https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01=${encodeURIComponent(n)}`,
  },
  {
    id: "fedex",
    name: "FedEx",
    test: (n) => /^\d{12}$|^\d{15}$/.test(n),
    trackUrl: (n) =>
      `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(n)}`,
  },
  {
    id: "sf",
    name: "顺丰",
    test: (n) => /^SF\d{10,15}$/i.test(n) || /^SF[A-Z0-9]+$/i.test(n),
    trackUrl: (n) =>
      `https://www.sf-express.com/chn/sc/waybill/waybill-detail/?waybillNo=${encodeURIComponent(n)}`,
  },
  {
    id: "yamato",
    name: "ヤマト運輸",
    test: (n) => /^\d{4}-?\d{4}-?\d{4}$/.test(n),
    trackUrl: (n) =>
      `https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01=${encodeURIComponent(n.replace(/-/g, ""))}`,
  },
  {
    id: "ecms",
    name: "ECMS",
    test: (n) => /^ESECMJ\d+/i.test(n),
    trackUrl: (n) =>
      `https://www.ecmsglobal.com/zh-CN/tracking.html?number=${encodeURIComponent(n)}`,
  },
  {
    id: "china-post",
    name: "中国邮政 / EMS",
    test: (n) => /^[A-Z]{2}\d{9}[A-Z]{2}$/i.test(n),
    trackUrl: (n) =>
      `https://www.ems.com.cn/queryListOut?mailNum=${encodeURIComponent(n)}`,
  },
];

export function normalizeTrackingNo(raw) {
  return String(raw || "")
    .trim()
    .replace(/\s+/g, "")
    .toUpperCase();
}

export function guessCarrier(trackingNo) {
  const n = normalizeTrackingNo(trackingNo);
  if (!n) return null;
  for (const c of CARRIERS) {
    if (c.test(n)) return { id: c.id, name: c.name };
  }
  return null;
}

export function carrierOfficialUrl(trackingNo, carrierHint) {
  const n = normalizeTrackingNo(trackingNo);
  if (!n) return null;
  const hint = String(carrierHint || "").toLowerCase();
  if (hint) {
    const byHint = CARRIERS.find(
      (c) =>
        hint.includes(c.id) ||
        hint.includes(c.name.toLowerCase()) ||
        (c.id === "sf" && hint.includes("顺丰")) ||
        (c.id === "yamato" &&
          (hint.includes("yamato") || hint.includes("ヤマト"))),
    );
    if (byHint) return byHint.trackUrl(n);
  }
  const guessed = guessCarrier(n);
  if (!guessed) return null;
  const c = CARRIERS.find((x) => x.id === guessed.id);
  return c ? c.trackUrl(n) : null;
}

export function seventeenTrackUrl(trackingNo) {
  const n = normalizeTrackingNo(trackingNo);
  return `https://t.17track.net/zh-cn#nums=${encodeURIComponent(n)}`;
}
