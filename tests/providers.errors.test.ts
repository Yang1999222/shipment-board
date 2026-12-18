import { describe, expect, it } from "vitest";
import {
  classifyProviderError,
  withProviderErrorClass,
} from "../scripts/providers/errors.mjs";
import { mockProvider } from "../scripts/providers/mock.mjs";
import { queryWithActiveProvider } from "../scripts/providers/index.mjs";
import { formatProviderFailure } from "../src/lib/providerErrors.ts";

describe("classifyProviderError", () => {
  it("maps auth / quota / not_found / network", () => {
    expect(
      classifyProviderError({ message: "17TRACK 401: unauthorized" }),
    ).toBe("auth");
    expect(classifyProviderError({ status: 429, message: "rate limit" })).toBe(
      "quota",
    );
    expect(
      classifyProviderError({ message: "TrackingMore 暂无此单记录" }),
    ).toBe("not_found");
    expect(
      classifyProviderError({ message: "fetch failed: ETIMEDOUT" }),
    ).toBe("network");
  });

  it("marks connected-empty as empty", () => {
    expect(
      classifyProviderError({
        ok: true,
        eventCount: 0,
        message: "接口已连通，但还没有轨迹节点",
      }),
    ).toBe("empty");
  });
});

describe("withProviderErrorClass + mock", () => {
  it("annotates simulated auth/quota failures", async () => {
    const auth = withProviderErrorClass(await mockProvider.query("AUTH999"));
    expect(auth.ok).toBe(false);
    expect(auth.errorClass).toBe("auth");
    expect(auth.message).toMatch(/凭证/);

    const quota = withProviderErrorClass(await mockProvider.query("QUOTA1"));
    expect(quota.errorClass).toBe("quota");
  });
});

describe("queryWithActiveProvider classification", () => {
  it("returns classified mock failure under TRACK_PROVIDER=mock", async () => {
    const prev = process.env.TRACK_PROVIDER;
    process.env.TRACK_PROVIDER = "mock";
    try {
      const result = await queryWithActiveProvider("FAIL123", "DHL");
      expect(result.ok).toBe(false);
      expect(result.errorClass).toBe("upstream");
      expect(String(result.message)).toMatch(/供应商接口异常|失败/);
    } finally {
      if (prev === undefined) delete process.env.TRACK_PROVIDER;
      else process.env.TRACK_PROVIDER = prev;
    }
  });
});

describe("formatProviderFailure", () => {
  it("prefixes readable class labels", () => {
    expect(
      formatProviderFailure({
        errorClass: "quota",
        message: "429 too many",
        provider: "trackingmore",
      }),
    ).toMatch(/额度/);
  });
});

describe("v2.61.1 服务商自带的分类", () => {
  it("承运商对不上：保留分类、加上标签", async () => {
    const { withProviderErrorClass } = await import("../scripts/providers/errors.mjs");
    const r = withProviderErrorClass({ ok: false, events: [], errorClass: "carrier_mismatch", message: "登记成了 poste-italiane" });
    expect(r.errorClass).toBe("carrier_mismatch");
    expect(r.message).toBe("承运商对不上：登记成了 poste-italiane");
  });
});
