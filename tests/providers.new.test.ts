/**
 * AfterShip / 快递鸟 / 顺丰直连 adapters with fetch mocked: request shape,
 * signatures, response mapping and error classes. (Not verified against the
 * live APIs: that needs real keys, see 「测试连接」 on the settings page.)
 */
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { afterShipProvider, afterShipSlug } from "../scripts/providers/aftership.mjs";
import { kdniaoDataSign, kdniaoProvider, kdniaoShipperCode } from "../scripts/providers/kdniao.mjs";
import { isSfWaybill, javaUrlEncode, sfExpressProvider, sfMsgDigest } from "../scripts/providers/sfexpress.mjs";
import { classifyProviderError } from "../scripts/providers/errors.mjs";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("AfterShip", () => {
  it("returns an existing tracking with checkpoints newest first", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      json({
        meta: { code: 200 },
        data: {
          trackings: [
            {
              tracking_number: "1Z999",
              slug: "ups",
              tag: "InTransit",
              checkpoints: [
                { checkpoint_time: "2026-12-01T08:00:00Z", message: "Picked up", city: "Tokyo", country_region_name: "Japan" },
                { checkpoint_time: "2026-12-02T08:00:00Z", message: "Departed", location: "Narita" },
              ],
            },
          ],
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const r = await afterShipProvider.query("1Z999", "UPS", "as-key");
    expect(r.ok).toBe(true);
    expect(r.carrier).toBe("ups");
    expect(r.events.map((e: { description: string }) => e.description)).toEqual(["Departed", "Picked up"]);
    expect(r.events[1].location).toBe("Tokyo Japan");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://api.aftership.com/tracking/2024-04/trackings?tracking_numbers=1Z999");
    expect((init as RequestInit).headers).toMatchObject({ "as-api-key": "as-key" });
  });

  it("creates the tracking (with slug) when AfterShip does not have it yet", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ meta: { code: 200 }, data: { trackings: [] } }))
      .mockResolvedValueOnce(json({ meta: { code: 201 }, data: { id: "t1", tracking_number: "SF1", slug: "sf-express", checkpoints: [] } }, 201));
    vi.stubGlobal("fetch", fetchMock);
    const r = await afterShipProvider.query("SF1", "顺丰", "k");
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/已在 AfterShip 建单/);
    expect(classifyProviderError({ ok: r.ok, message: r.message, eventCount: 0 })).toBe("empty");
    const body = JSON.parse(String((fetchMock.mock.calls[1]![1] as RequestInit).body));
    expect(body).toEqual({ tracking_number: "SF1", slug: "sf-express" });
  });

  it("invalid key → auth error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ meta: { code: 401, message: "Invalid API key." } }, 401)));
    await expect(afterShipProvider.query("X1", "", "bad")).rejects.toThrow(/AfterShip 401/);
  });

  it("slug guesses", () => {
    expect(afterShipSlug("SF-Express")).toBe("sf-express");
    expect(afterShipSlug("日本郵便")).toBe("japan-post");
    expect(afterShipSlug("Some Local Courier")).toBe("");
  });
});

describe("快递鸟", () => {
  it("DataSign = Base64(md5 hex of RequestData + AppKey)", () => {
    const data = '{"LogisticCode":"123"}';
    const hex = createHash("md5").update(data + "KEY").digest("hex");
    expect(kdniaoDataSign(data, "KEY")).toBe(Buffer.from(hex).toString("base64"));
  });

  it("posts a signed form and maps Traces", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      json({
        Success: true,
        ShipperCode: "YTO",
        State: "2",
        Traces: [
          { AcceptTime: "2026-12-01 08:00:00", AcceptStation: "已揽收", Location: "杭州" },
          { AcceptTime: "2026-12-02 09:00:00", AcceptStation: "到达上海转运中心" },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const r = await kdniaoProvider.query("YT123", "圆通", undefined, {
      ebusinessId: "100001",
      apiKey: "secret",
      requestType: "8001",
    });
    expect(r.ok).toBe(true);
    expect(r.status).toBe("在途中");
    expect(r.events[0].description).toBe("到达上海转运中心");
    const form = new URLSearchParams(String((fetchMock.mock.calls[0]![1] as RequestInit).body));
    expect(form.get("EBusinessID")).toBe("100001");
    expect(form.get("RequestType")).toBe("8001");
    expect(JSON.parse(form.get("RequestData")!)).toEqual({ OrderCode: "", ShipperCode: "YTO", LogisticCode: "YT123" });
    expect(form.get("DataSign")).toBe(kdniaoDataSign(form.get("RequestData")!, "secret"));
  });

  it("detects the carrier first when the hint is unknown, and sends phone tail", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ Success: true, Shippers: [{ ShipperCode: "SF" }] }))
      .mockResolvedValueOnce(json({ Success: true, ShipperCode: "SF", State: "3", Traces: [{ AcceptTime: "t", AcceptStation: "已签收" }] }));
    vi.stubGlobal("fetch", fetchMock);
    await kdniaoProvider.query("SF1", "", undefined, { ebusinessId: "1", apiKey: "k", phoneTail: "1234" });
    const first = new URLSearchParams(String((fetchMock.mock.calls[0]![1] as RequestInit).body));
    expect(first.get("RequestType")).toBe("2002");
    const second = new URLSearchParams(String((fetchMock.mock.calls[1]![1] as RequestInit).body));
    expect(second.get("RequestType")).toBe("1002");
    expect(JSON.parse(second.get("RequestData")!).CustomerName).toBe("1234");
  });

  it("signature / account errors are auth; plan errors are quota", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ Success: false, Reason: "数据签名错误" })));
    const auth = await kdniaoProvider.query("X", "YTO", undefined, { ebusinessId: "1", apiKey: "k" }).catch((e: Error) => e.message);
    expect(classifyProviderError({ ok: false, message: String(auth), status: 401 })).toBe("auth");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ Success: false, Reason: "没有可用套餐，请购买" })));
    const quota = await kdniaoProvider.query("X", "YTO", undefined, { ebusinessId: "1", apiKey: "k" }).catch((e: Error) => e.message);
    expect(String(quota)).toMatch(/^Kdniao 429/);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ Success: false, Reason: "暂无轨迹信息" })));
    const empty = await kdniaoProvider.query("X", "YTO", undefined, { ebusinessId: "1", apiKey: "k" });
    expect(empty.ok).toBe(false);
    expect(classifyProviderError({ ok: empty.ok, message: empty.message, eventCount: 0 })).not.toBe("auth");
  });

  it("missing keys → no network call", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const r = await kdniaoProvider.query("X", "", undefined, {});
    expect(r.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shipper codes", () => {
    expect(kdniaoShipperCode("中通快递")).toBe("ZTO");
    expect(kdniaoShipperCode("JTSD")).toBe("JTSD");
    expect(kdniaoShipperCode("unknown carrier")).toBe("");
  });
});

describe("顺丰直连", () => {
  it("javaUrlEncode matches java.net.URLEncoder", () => {
    expect(javaUrlEncode("a b+c*~!'()")).toBe("a+b%2Bc*%7E%21%27%28%29");
    expect(javaUrlEncode("顺")).toBe("%E9%A1%BA");
  });

  it("msgDigest = Base64(MD5 bytes of URLEncode(msgData + timestamp + checkWord))", () => {
    const expected = createHash("md5").update(javaUrlEncode('{"a":1}' + "1700000000000" + "CW")).digest("base64");
    expect(sfMsgDigest('{"a":1}', "1700000000000", "CW")).toBe(expected);
  });

  it("posts the signed form and maps routes", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      json({
        apiResultCode: "A1000",
        apiResultData: JSON.stringify({
          success: true,
          errorCode: "S0000",
          msgData: {
            routeResps: [
              {
                mailNo: "SF1234567890123",
                routes: [
                  { acceptTime: "2026-12-01 10:00:00", acceptAddress: "深圳", remark: "顺丰已收取快件", opCode: "50" },
                  { acceptTime: "2026-12-02 11:00:00", acceptAddress: "上海", remark: "快件到达上海中转场", opCode: "30" },
                ],
              },
            ],
          },
        }),
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const r = await sfExpressProvider.query("sf1234567890123", "", undefined, {
      partnerId: "P1",
      checkWord: "CW",
      phoneTail: "5678",
    });
    expect(r.ok).toBe(true);
    expect(r.events[0].description).toBe("快件到达上海中转场");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://sfapi.sf-express.com/std/service");
    const form = new URLSearchParams(String((init as RequestInit).body));
    expect(form.get("serviceCode")).toBe("EXP_RECE_SEARCH_ROUTES");
    expect(form.get("partnerID")).toBe("P1");
    const msgData = JSON.parse(form.get("msgData")!);
    expect(msgData.trackingNumber).toEqual(["SF1234567890123"]);
    expect(msgData.checkPhoneNo).toBe("5678");
    expect(form.get("msgDigest")).toBe(sfMsgDigest(form.get("msgData")!, form.get("timestamp")!, "CW"));
  });

  it("sandbox host when chosen", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ apiResultCode: "A1000", apiResultData: "{}" }));
    vi.stubGlobal("fetch", fetchMock);
    await sfExpressProvider.query("SF1234567890123", "", undefined, { partnerId: "P", checkWord: "C", env: "sandbox" });
    expect(String(fetchMock.mock.calls[0]![0])).toContain("sfapi-sbox");
  });

  it("bad signature (A1006) → auth; non-SF number → invalid without a request", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ apiResultCode: "A1006", apiErrorMsg: "数字签名无效" })));
    await expect(
      sfExpressProvider.query("SF1234567890123", "", undefined, { partnerId: "P", checkWord: "C" }),
    ).rejects.toThrow(/SF 401/);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const r = await sfExpressProvider.query("YT9988776655", "", undefined, { partnerId: "P", checkWord: "C" });
    expect(classifyProviderError({ ok: false, message: r.message })).toBe("invalid");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(isSfWaybill("SF1234567890123")).toBe(true);
    expect(isSfWaybill("YT1234")).toBe(false);
  });
});
