import { afterEach, describe, expect, it, vi } from "vitest";
import {
  kuaidi100Provider,
  signKuaidi100Param,
} from "../scripts/providers/kuaidi100.mjs";
import {
  queryWithActiveProvider,
  resolveProvider,
} from "../scripts/providers/index.mjs";

const TM = "TRACKINGMORE_API_KEY";
const S17 = `${"SEVENTEEN"}TRACK_API_KEY`;
const S24 = "SHIP24_API_KEY";
const KC = "KUAIDI100_CUSTOMER";
const KK = "KUAIDI100_KEY";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.TRACK_PROVIDER;
  delete process.env[TM];
  delete process.env[S17];
  delete process.env[S24];
  delete process.env[KC];
  delete process.env[KK];
  delete process.env.KUAIDI100_PHONE;
});

describe("kuaidi100Provider", () => {
  it("signs param + key + customer as MD5 upper", () => {
    expect(signKuaidi100Param('{"com":"yuantong","num":"1"}', "key", "cust")).toBe(
      signKuaidi100Param('{"com":"yuantong","num":"1"}', "key", "cust"),
    );
    expect(signKuaidi100Param("p", "k", "c")).toMatch(/^[A-F0-9]{32}$/);
  });

  it("returns missing-credential message without network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await kuaidi100Provider.query("SF1234567890", "shunfeng");
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/KUAIDI100/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts form body and maps trajectory", async () => {
    process.env[KC] = "cust";
    process.env[KK] = "secret-key";
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          message: "ok",
          status: "200",
          state: "3",
          com: "yuantong",
          nu: "YT1234567890",
          data: [
            {
              time: "2026-12-01 18:00:00",
              ftime: "2026-12-01 18:00:00",
              context: "快件已签收",
            },
            {
              time: "2026-12-01 10:00:00",
              ftime: "2026-12-01 10:00:00",
              context: "运输中",
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await kuaidi100Provider.query(
      "YT1234567890",
      "yuantong",
      "cust",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("poll/query.do");
    expect(init.headers["Content-Type"]).toMatch(/x-www-form-urlencoded/);
    const body = new URLSearchParams(init.body);
    expect(body.get("customer")).toBe("cust");
    expect(body.get("sign")).toMatch(/^[A-F0-9]{32}$/);
    const param = JSON.parse(body.get("param")!);
    expect(param.com).toBe("yuantong");
    expect(param.num).toBe("YT1234567890");
    expect(result.ok).toBe(true);
    expect(result.provider).toBe("kuaidi100");
    expect(result.status).toBe("签收");
    expect(result.events?.[0]?.description).toMatch(/签收/);
  });

  it("throws quota class on returnCode 504", async () => {
    process.env[KC] = "cust";
    process.env[KK] = "secret-key";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            returnCode: "504",
            message: "访问过于频繁请24小时后再查",
          }),
          { status: 200 },
        ),
      ),
    );
    await expect(
      kuaidi100Provider.query("YT1234567890", "yuantong"),
    ).rejects.toThrow(/Kuaidi100 429/);
  });
});

describe("resolveProvider kuaidi100", () => {
  it("forces and auto-selects when only kuaidi credentials exist", () => {
    process.env[KC] = "cust";
    process.env[KK] = "key";
    process.env.TRACK_PROVIDER = "kuaidi100";
    expect(resolveProvider().reason).toBe("forced_kuaidi100");

    process.env.TRACK_PROVIDER = "auto";
    expect(resolveProvider().provider.id).toBe("kuaidi100");
    expect(resolveProvider().reason).toBe("auto_kuaidi100");
  });

  it("keeps Ship24 ahead of kuaidi100 in auto", () => {
    process.env.TRACK_PROVIDER = "auto";
    process.env[S24] = "apik_x";
    process.env[KC] = "cust";
    process.env[KK] = "key";
    expect(resolveProvider().provider.id).toBe("ship24");
  });
});

describe("queryWithActiveProvider kuaidi100", () => {
  it("attaches quota errorClass", async () => {
    process.env.TRACK_PROVIDER = "kuaidi100";
    process.env[KC] = "cust";
    process.env[KK] = "key";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ returnCode: "504", message: "too frequent" }),
          { status: 200 },
        ),
      ),
    );
    const result = await queryWithActiveProvider("YT1234567890", "yuantong");
    expect(result.ok).toBe(false);
    expect(result.errorClass).toBe("quota");
    expect(result.provider).toBe("kuaidi100");
  });
});
