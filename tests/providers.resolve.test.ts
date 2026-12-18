import { afterEach, describe, expect, it } from "vitest";
import { resolveProvider } from "../scripts/providers/index.mjs";

const TM = "TRACKINGMORE_API_KEY";
const S17 = `${"SEVENTEEN"}TRACK_API_KEY`;
const S24 = "SHIP24_API_KEY";
const KC = "KUAIDI100_CUSTOMER";
const KK = "KUAIDI100_KEY";

afterEach(() => {
  delete process.env.TRACK_PROVIDER;
  delete process.env[TM];
  delete process.env[S17];
  delete process.env[S24];
  delete process.env[KC];
  delete process.env[KK];
});

describe("resolveProvider auto preference", () => {
  it("prefers TrackingMore over 17track when both keys exist", () => {
    process.env.TRACK_PROVIDER = "auto";
    process.env[TM] = "tm-test-key";
    process.env[S17] = "seventeen-test-key";
    const resolved = resolveProvider();
    expect(resolved.provider.id).toBe("trackingmore");
    expect(resolved.reason).toBe("auto_trackingmore");
  });

  it("uses 17track in auto when only that key exists", () => {
    process.env.TRACK_PROVIDER = "auto";
    process.env[S17] = "seventeen-test-key";
    const resolved = resolveProvider();
    expect(resolved.provider.id).toBe("17track");
    expect(resolved.reason).toBe("auto_17track");
  });

  it("uses ship24 in auto when only that key exists", () => {
    process.env.TRACK_PROVIDER = "auto";
    process.env[S24] = "apik_test";
    const resolved = resolveProvider();
    expect(resolved.provider.id).toBe("ship24");
    expect(resolved.reason).toBe("auto_ship24");
  });

  it("prefers 17track over ship24 when both keys exist", () => {
    process.env.TRACK_PROVIDER = "auto";
    process.env[S17] = "seventeen-test-key";
    process.env[S24] = "apik_test";
    const resolved = resolveProvider();
    expect(resolved.provider.id).toBe("17track");
    expect(resolved.reason).toBe("auto_17track");
  });

  it("uses kuaidi100 in auto when only those credentials exist", () => {
    process.env.TRACK_PROVIDER = "auto";
    process.env[KC] = "cust";
    process.env[KK] = "key";
    const resolved = resolveProvider();
    expect(resolved.provider.id).toBe("kuaidi100");
    expect(resolved.reason).toBe("auto_kuaidi100");
  });
});
