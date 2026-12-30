import { afterEach, describe, expect, it, vi } from "vitest";
import { trackingMoreProvider } from "../scripts/providers/trackingmore.mjs";
import { trackingMoreCourier } from "../scripts/providers/carrierCodes.mjs";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("trackingMoreProvider", () => {
  it("returns missing-key message without calling network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await trackingMoreProvider.query("ABC123", undefined, "");
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/TRACKINGMORE_API_KEY/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("detects courier, creates, then re-gets when TrackingMore returns 4102", async () => {
    const fetchMock = vi
      .fn()
      // get → missing
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            meta: {
              code: 4102,
              message:
                "Tracking No. no exists. Please use 「Create a tracking」 API first to create shipment.",
            },
            data: null,
          }),
          { status: 400 },
        ),
      )
      // detect
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            meta: { code: 200, message: "ok" },
            data: [{ courier_code: "dhl" }],
          }),
          { status: 200 },
        ),
      )
      // create
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ meta: { code: 200, message: "Success" }, data: {} }),
          { status: 200 },
        ),
      )
      // get again
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            meta: { code: 200, message: "Success" },
            data: [
              {
                courier_code: "dhl",
                delivery_status: "transit",
                origin_info: {
                  trackinfo: [
                    {
                      checkpoint_date: "2026-11-30 10:00:00",
                      tracking_detail: "Shipment picked up",
                      location: "HKG",
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await trackingMoreProvider.query(
      "JT123456789CN",
      undefined,
      "test-key",
    );
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(String(fetchMock.mock.calls[1][0])).toContain("/couriers/detect");
    expect(String(fetchMock.mock.calls[2][0])).toContain("/trackings/create");
    const createBody = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(createBody.courier_code).toBe("dhl");
    expect(result.ok).toBe(true);
    expect(result.provider).toBe("trackingmore");
    expect(result.carrier).toBe("dhl");
    expect(result.events?.[0]?.description).toMatch(/picked up/i);
  });
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const row = (courier: string, detail?: string) => ({
  courier_code: courier,
  delivery_status: detail ? "transit" : "pending",
  origin_info: { trackinfo: detail ? [{ checkpoint_date: "2026-12-17 10:00:00", tracking_detail: detail, location: "MEMPHIS TN" }] : [] },
});

describe("v2.61.1 TrackingMore 按包裹上的承运商查", () => {
  it("看板上的承运商名称 → TrackingMore 代码", () => {
    expect(trackingMoreCourier("FedEx")).toBe("fedex");
    expect(trackingMoreCourier("UPS")).toBe("ups");
    expect(trackingMoreCourier("UPS（USPS 派送）")).toBe("ups");
    expect(trackingMoreCourier("USPS")).toBe("usps");
    expect(trackingMoreCourier("DHL")).toBe("dhl");
    expect(trackingMoreCourier("顺丰速运")).toBe("sf-express");
    expect(trackingMoreCourier("中国邮政 EMS")).toBe("china-ems");
    expect(trackingMoreCourier("中国邮政")).toBe("china-post");
    expect(trackingMoreCourier("日本邮政")).toBe("japan-post");
    expect(trackingMoreCourier("黑猫（Yamato）")).toBe("taqbin-jp");
    expect(trackingMoreCourier("ヤマト運輸")).toBe("taqbin-jp");
    expect(trackingMoreCourier("佐川急便")).toBe("sagawa");
    expect(trackingMoreCourier("京东物流")).toBe("jd-logistics");
    expect(trackingMoreCourier("Acme Express")).toBeUndefined();
    expect(trackingMoreCourier("")).toBeUndefined();
  });

  it("已有这家的记录：直接用，不再登记", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("poste-italiane"), row("fedex", "Picked up")] }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await trackingMoreProvider.query("1234567890", "FedEx", "test-key");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
    expect(r.carrier).toBe("fedex");
  });

  it("记录被认成别家（意大利邮政）：按 FedEx 再登记，然后取 FedEx 那条", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("poste-italiane")] }))
      .mockResolvedValueOnce(json({ meta: { code: 200, message: "Success" }, data: {} }))
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("poste-italiane"), row("fedex", "Picked up")] }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await trackingMoreProvider.query("1234567890", "FedEx", "test-key");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[1][0])).toContain("/trackings/create");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).courier_code).toBe("fedex");
    expect(r.ok).toBe(true);
    expect(r.carrier).toBe("fedex");
    expect(r.events?.[0]?.description).toBe("Picked up");
  });

  it("登记后 FedEx 那条还没出来：说清楚，不拿别家的空记录", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("poste-italiane")] }))
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: {} }))
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("poste-italiane")] }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await trackingMoreProvider.query("1234567890", "FedEx", "test-key");
    expect(r.ok).toBe(false);
    expect(r.carrier).toBeUndefined();
    expect(r.message).toMatch(/已按 fedex.*poste-italiane/);
  });

  it("TrackingMore 拒绝重新登记：不报错，提示去后台删掉错的记录", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("poste-italiane")] }))
      .mockResolvedValueOnce(json({ meta: { code: 4016, message: "Tracking already exists" }, data: null }, 400))
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("poste-italiane")] }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await trackingMoreProvider.query("1234567890", "FedEx", "test-key");
    // 回「已存在」却取不到 FedEx 那条 → 它只按单号认，提示去后台删
    expect(r.ok).toBe(false);
    expect(r.errorClass).toBe("carrier_mismatch");
    expect(r.message).toMatch(/poste-italiane.*被拒/);

    const fetch2 = vi
      .fn()
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("poste-italiane")] }))
      .mockResolvedValueOnce(json({ meta: { code: 4120, message: "The value of courier_code is invalid" }, data: null }, 400));
    vi.stubGlobal("fetch", fetch2);
    const r2 = await trackingMoreProvider.query("1234567890", "FedEx", "test-key");
    expect(fetch2).toHaveBeenCalledTimes(2);
    expect(r2.ok).toBe(false);
    expect(r2.errorClass).toBe("carrier_mismatch");
    expect(r2.message).toMatch(/后台删掉/);
  });

  it("查询成功但没有数据、也没填承运商：自动识别后登记（以前会一直空着）", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: [] }))
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: [{ courier_code: "dhl" }] }))
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: {} }))
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("dhl", "Shipment picked up")] }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await trackingMoreProvider.query("1234567890", undefined, "test-key");
    expect(String(fetchMock.mock.calls[1][0])).toContain("/couriers/detect");
    expect(String(fetchMock.mock.calls[2][0])).toContain("/trackings/create");
    expect(r.ok).toBe(true);
    expect(r.carrier).toBe("dhl");
  });

  it("没轨迹时说明 TrackingMore 按哪家在查", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("fedex")] })));
    const r = await trackingMoreProvider.query("1234567890", "FedEx", "test-key");
    expect(r.message).toMatch(/按 fedex 查/);
  });
});

describe("v3.18.1 DPD 中国、顺丰国际", () => {
  const missing = (code = 4102) => json({ meta: { code, message: "Tracking No. no exists. Please use 「Create a tracking」 API first to create shipment." }, data: null }, 400);
  const needsField = () => json({ meta: { code: 4122, message: "Missing or invalid value of the special required fields for this courier." }, data: null }, 400);
  const created = () => json({ meta: { code: 200, message: "Success" }, data: {} });
  const calls = (m: ReturnType<typeof vi.fn>) => m.mock.calls.filter((c) => String(c[0]).includes("/trackings/create")).map((c) => JSON.parse(c[1].body));

  it("名称对到各自的代码，不混进国内顺丰", () => {
    for (const n of ["顺丰国际", "SF International", "SF Express International", "sfb2c"]) expect(trackingMoreCourier(n)).toBe("sfb2c");
    for (const n of ["顺丰速运", "SF Express", "顺丰"]) expect(trackingMoreCourier(n)).toBe("sf-express");
    for (const n of ["DPD 中国", "DPD China", "DPD（中国）", "dpd-china", "DPD CN"]) expect(trackingMoreCourier(n)).toBe("dpd-china");
    expect(trackingMoreCourier("DPD UK")).toBe("dpd-uk");
    // 别的国家的 DPD 要邮编，看板没有：照旧交给它自己认
    expect(trackingMoreCourier("DPD 德国")).toBeUndefined();
  });

  it("DPD 中国：直接按 dpd-china 登记，不去猜", async () => {
    const m = vi.fn().mockResolvedValueOnce(missing()).mockResolvedValueOnce(created()).mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("dpd-china", "Departed")] }));
    vi.stubGlobal("fetch", m);
    const r = await trackingMoreProvider.query("10000000001", "DPD China", "test-key");
    expect(m).toHaveBeenCalledTimes(3);
    expect(calls(m)).toEqual([{ tracking_number: "10000000001", courier_code: "dpd-china" }]);
    expect(r.ok).toBe(true);
  });

  it("写着「顺丰速运」、那边登记成顺丰国际：照用，不当成对不上", async () => {
    const m = vi.fn().mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("sfb2c", "Shipment picked up")] }));
    vi.stubGlobal("fetch", m);
    const r = await trackingMoreProvider.query("SF1000000000001", "顺丰速运", "test-key");
    expect(m).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: true, carrier: "sfb2c" });
  });

  it("国内顺丰要手机尾号、没填：改按顺丰国际登记；还没轨迹时说明国内顺丰要填什么", async () => {
    const m = vi.fn().mockResolvedValueOnce(missing()).mockResolvedValueOnce(needsField()).mockResolvedValueOnce(created()).mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("sfb2c")] }));
    vi.stubGlobal("fetch", m);
    const r = await trackingMoreProvider.query("SF1000000000001", "顺丰速运", "test-key");
    expect(calls(m).map((b) => b.courier_code)).toEqual(["sf-express", "sfb2c"]);
    expect(r.ok).toBe(false);
    expect(r.errorClass).toBeUndefined();
    expect(r.message).toMatch(/已建单.*国内顺丰.*手机号后四位/);
  });

  it("填了手机尾号：跟着国内顺丰一起送去；国际那条空着，也补登记国内的", async () => {
    const m = vi.fn().mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("sfb2c")] })).mockResolvedValueOnce(created()).mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("sfb2c"), row("sf-express", "已签收")] }));
    vi.stubGlobal("fetch", m);
    const r = await trackingMoreProvider.query("SF1000000000001", "顺丰速运", "test-key", { apiKey: "test-key", phoneTail: "0000" });
    expect(calls(m)).toEqual([{ tracking_number: "SF1000000000001", courier_code: "sf-express", tracking_postal_code: "0000" }]);
    expect(r).toMatchObject({ ok: true, carrier: "sf-express" });
    expect(JSON.stringify(r.message ?? "")).not.toContain("0000");
  });

  it("国内那条登记被拒：照旧说国际那条的情况，不报错", async () => {
    for (const refused of [needsField(), json({ meta: { code: 4190, message: "Reached the maximum quota limit." }, data: null }, 400)]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("sfb2c")] })).mockResolvedValueOnce(refused));
      const r = await trackingMoreProvider.query("SF1000000000001", "顺丰速运", "test-key", { apiKey: "test-key", phoneTail: "0000" });
      expect(r).toMatchObject({ ok: false, carrier: "sfb2c" });
      expect(r.errorClass).toBeUndefined();
    }
  });

  it("写明「顺丰国际」、那边只有一条空的国内记录：补登记国际的；国内那条有轨迹就直接用", async () => {
    const m = vi.fn().mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("sf-express")] })).mockResolvedValueOnce(created()).mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("sf-express"), row("sfb2c", "Picked up")] }));
    vi.stubGlobal("fetch", m);
    const r = await trackingMoreProvider.query("SF1000000000001", "顺丰国际", "test-key");
    expect(calls(m).map((b) => b.courier_code)).toEqual(["sfb2c"]);
    expect(r).toMatchObject({ ok: true, carrier: "sfb2c" });
    const one = vi.fn().mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("sf-express", "已签收")] }));
    vi.stubGlobal("fetch", one);
    expect((await trackingMoreProvider.query("SF1000000000001", "顺丰国际", "test-key")).ok).toBe(true);
    expect(one).toHaveBeenCalledTimes(1);
  });

  it("写明「顺丰国际」的只按国际登记，不拿手机尾号", async () => {
    const m = vi.fn().mockResolvedValueOnce(missing()).mockResolvedValueOnce(created()).mockResolvedValueOnce(json({ meta: { code: 200 }, data: [row("sfb2c", "Picked up")] }));
    vi.stubGlobal("fetch", m);
    await trackingMoreProvider.query("SF1000000000001", "顺丰国际", "test-key", { apiKey: "test-key", phoneTail: "0000" });
    expect(calls(m)).toEqual([{ tracking_number: "SF1000000000001", courier_code: "sfb2c" }]);
  });

  it("别家要额外资料的：说清楚少什么、怎么办，不写成「暂无此单」", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(missing()).mockResolvedValueOnce(needsField()));
    const r = await trackingMoreProvider.query("10000000001", "DPD", "test-key").catch((e: Error) => ({ message: e.message, errorClass: "抛出" }));
    expect(r).toMatchObject({ ok: false, errorClass: "needs_info" });
    expect(r.message).toMatch(/邮编.*「DPD 中国」/);
  });
});
