import { afterEach, describe, expect, it, vi } from "vitest";
import { testProvider } from "../scripts/providers/index.mjs";
import { seventeenTrackProvider } from "../scripts/providers/seventeentrack.mjs";

describe("17TRACK provider", () => {
  it("requires api key", async () => {
    const result = await seventeenTrackProvider.query("SF123", "顺丰", "");
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/SEVENTEENTRACK_API_KEY/);
  });

  it("maps realtime accepted events", async () => {
    const sample = {
      data: {
        accepted: [
          {
            number: "270434455123",
            track_info: {
              latest_status: { status: "InTransit", stage: "Departure" },
              tracking: {
                providers: [
                  {
                    provider: { key: 100003, name: "Fedex" },
                    events: [
                      {
                        time_iso: "2023-08-14T00:00:00-05:00",
                        description: "At local FedEx facility",
                        location: "ANCHORAGE, AK, US",
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      },
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(sample),
      })),
    );

    const result = await seventeenTrackProvider.query(
      "270434455123",
      "",
      "test-key",
    );
    expect(result.ok).toBe(true);
    expect(result.provider).toBe("17track");
    expect(result.carrier).toBe("Fedex");
    expect(result.events[0]?.description).toMatch(/FedEx/);

    vi.unstubAllGlobals();
  });
});

describe("v3.18.4 17TRACK 查不了的时候，说清楚怎么办", () => {
  afterEach(() => vi.unstubAllGlobals());

  const NO = "ESECMJ0000000001";
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const failed = (code: number, message: string) => ({ code: 401, data: { errors: [{ code, message }] } });
  const stub = (make: (url: string) => Response) => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => make(String(url)));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it.each([401, 200])("密钥不对（HTTP %i）：填不填单号都说同一句，不露出原始 JSON", async (status) => {
    const fetchMock = stub(() => reply(failed(-18010002, "Access token is invalid."), status));
    const withNo = await testProvider("17track", { apiKey: "bad" }, NO);
    // 换个接口也一样，只问一次
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const keyOnly = await testProvider("17track", { apiKey: "bad" });
    for (const r of [withNo, keyOnly]) {
      expect(r).toMatchObject({ ok: false, verdict: "auth", errorClass: "auth" });
      expect(r.message).toMatch(/^凭证无效或未授权：17TRACK 不认这个密钥。/);
      expect(r.message).toContain("先点「保存」再测试");
      expect(r.message).toContain("17TRACK 原话：Access token is invalid.");
      expect(r.message).not.toMatch(/未知错误|[{}]/);
    }
    expect(withNo.message).toBe(keyOnly.message);
  });

  it.each([
    ["登记", 2],
    ["取结果", 3],
  ])("实时接口断网，%s时才说密钥不对：还是只说密钥，不附断网", async (_step, calls) => {
    let n = 0;
    const fetchMock = stub(() => {
      n += 1;
      if (n === calls) return reply(failed(-18010002, "Access token is invalid."), 401);
      throw new TypeError("fetch failed");
    });
    const r = await testProvider("17track", { apiKey: "bad" }, NO);
    expect(fetchMock).toHaveBeenCalledTimes(calls);
    expect(r.verdict).toBe("auth");
    expect(r.message).toMatch(/^凭证无效或未授权：17TRACK 不认这个密钥。/);
    expect(r.message).not.toContain("fetch failed");
  });

  it("IP 不在白名单、账号停用：不叫人去换密钥", async () => {
    stub(() => reply(failed(-18010001, "Your IP is not in the whitelist."), 401));
    const ip = await testProvider("17track", { apiKey: "k" }, NO);
    expect(ip.verdict).toBe("auth");
    expect(ip.message).toContain("白名单");
    expect(ip.message).not.toContain("不认这个密钥");
    stub(() => reply(failed(-18010004, "The account is disabled."), 401));
    expect((await testProvider("17track", { apiKey: "k" }, NO)).message).toContain("账号被停用");
  });

  it("只是没开通实时接口：照旧登记后再查，不当成密钥不对", async () => {
    const fetchMock = stub((url) =>
      url.endsWith("/getRealTimeTrackInfo")
        ? reply(failed(-18019912, "Unauthorized account access to the real-time interface."), 401)
        : url.endsWith("/register")
          ? reply({ code: 0, data: { accepted: [{ number: NO }] } })
          : reply({
              code: 0,
              data: {
                accepted: [
                  { number: NO, track_info: { tracking: { providers: [{ provider: { name: "ECMS" }, events: [{ time_iso: "2026-01-02T00:00:00Z", description: "Departed" }] }] } } },
                ],
              },
            }),
    );
    const r = await testProvider("17track", { apiKey: "k" }, NO);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(r).toMatchObject({ ok: true, verdict: "query_ok" });
  });

  const NOT_YET = { code: 0, data: { accepted: [], rejected: [{ number: NO, error: { code: -18019909, message: "No tracking information at this time." } }] } };
  const noRealtime = () => reply({ code: 0, data: { errors: [{ code: -18019912, message: "The real-time query interface is not authorized." }] } });

  it.each([
    ["第一次查", { code: 0, data: { accepted: [{ number: NO }], rejected: [] } }, "刚登记这单", "几分钟"],
    ["以前登记过", { code: 0, data: { accepted: [], rejected: [{ number: NO, error: { code: -18019901, message: "Already registered." } }] } }, "还没取到轨迹", "过会儿再查"],
  ])("没开通实时接口、%s：说还在取轨迹，不说没有这单", async (_when, registered, says, wait) => {
    stub((url) => (url.endsWith("/getRealTimeTrackInfo") ? noRealtime() : reply(url.endsWith("/register") ? registered : NOT_YET)));
    const r = await testProvider("17track", { apiKey: "k" }, NO);
    expect(r).toMatchObject({ ok: true, verdict: "key_ok", errorClass: "empty" });
    expect(r.message).toMatch(/^密钥有效。已连通但暂无轨迹：17TRACK /);
    expect(r.message).toContain(says);
    expect(r.message).toContain(wait);
    expect(r.message).not.toMatch(/暂无此单|No tracking/);
  });

  it("额度用完、登记不上：说登记没成的原因", async () => {
    stub((url) =>
      url.endsWith("/getRealTimeTrackInfo")
        ? noRealtime()
        : url.endsWith("/register")
          ? reply({ code: 0, data: { accepted: [], rejected: [{ number: NO, error: { code: -18019908, message: "Your quotas have run out." } }] } })
          : reply({ code: 0, data: { accepted: [], rejected: [{ number: NO, error: { code: -18019902, message: "Not registered." } }] } }),
    );
    const r = await testProvider("17track", { apiKey: "k" }, NO);
    expect(r).toMatchObject({ ok: false, verdict: "quota" });
    expect(r.message).toContain("没登记成这单：Your quotas have run out.");
  });

  it("查不到这单：密钥算有效，分类只写一遍", async () => {
    stub(() => reply({ code: 0, data: { accepted: [], rejected: [{ number: NO, error: { code: -18019902, message: "暂无此单" } }] } }));
    const r = await testProvider("17track", { apiKey: "k" }, NO);
    expect(r.ok).toBe(true);
    expect(r.message.match(/供应商暂无此单/g)).toHaveLength(1);
  });
});
