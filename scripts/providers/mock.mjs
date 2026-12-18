/**
 * Mock logistics provider for local demos.
 * Deterministic events from tracking number — not real carrier data.
 */

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

export const mockProvider = {
  id: "mock",
  name: "模拟供应商（Mock）",
  async query(trackingNo, carrierHint) {
    const n = String(trackingNo || "").trim();
    if (!n) {
      return {
        ok: false,
        events: [],
        message: "缺少运单号",
        provider: "mock",
      };
    }
    if (/FAIL|ERROR/i.test(n)) {
      return {
        ok: false,
        events: [],
        carrier: carrierHint || undefined,
        status: undefined,
        message: "模拟供应商：查询失败（运单号含 FAIL/ERROR）",
        provider: "mock",
        errorClass: "upstream",
        raw: { simulatedError: true, trackingNo: n },
      };
    }
    if (/QUOTA|429/i.test(n)) {
      return {
        ok: false,
        events: [],
        carrier: carrierHint || undefined,
        message: "模拟供应商：额度用尽",
        provider: "mock",
        errorClass: "quota",
        raw: { simulatedQuota: true, trackingNo: n },
      };
    }
    if (/AUTH|401/i.test(n)) {
      return {
        ok: false,
        events: [],
        carrier: carrierHint || undefined,
        message: "模拟供应商：凭证无效",
        provider: "mock",
        errorClass: "auth",
        raw: { simulatedAuth: true, trackingNo: n },
      };
    }

    const seed = hash(n);
    const base = Date.UTC(2026, 9, 20 + (seed % 5), 8, 0, 0);
    const events = [
      {
        time: new Date(base).toISOString(),
        description: "【模拟】已揽收",
        location: "Origin Hub",
      },
      {
        time: new Date(base + 36 * 3600e3).toISOString(),
        description: "【模拟】运输中 / Departed facility",
        location: "Transit Hub",
      },
      {
        time: new Date(base + 72 * 3600e3).toISOString(),
        description: "【模拟】到达目的地分拨中心",
        location: "Destination Hub",
      },
    ];
    if (seed % 3 === 0) {
      events.push({
        time: new Date(base + 90 * 3600e3).toISOString(),
        description: "【模拟】派送中",
        location: "Local Depot",
      });
    }

    events.reverse();
    return {
      ok: true,
      carrier: carrierHint || "MockCarrier",
      status: seed % 3 === 0 ? "运输中" : "运输中",
      events,
      message: "来自模拟供应商，非正式物流数据",
      provider: "mock",
      raw: { simulated: true, trackingNo: n, eventCount: events.length },
    };
  },
};
