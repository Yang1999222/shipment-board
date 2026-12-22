import { describe, expect, it } from "vitest";
import { defaultChannel } from "../src/lib/sellChannel.ts";

const [xy, tb, jd] = [{ id: "xy" }, { id: "tb" }, { id: "jd" }];
const all = [xy, tb, jd];
const on = (...ids: string[]) => ({ channelIds: ids });

describe("卖出时默认的渠道", () => {
  it("只上架在淘宝的货默认淘宝，不管上次用的是哪个", () => {
    expect(defaultChannel(all, [on("tb")], "xy")).toBe(tb);
    expect(defaultChannel(all, [on("tb", "jd"), on("tb")], "xy")).toBe(tb);
  });
  it("挂了几处的，上次用的在里面就用它，不在就用第一处", () => {
    expect(defaultChannel(all, [on("tb", "jd")], "jd")).toBe(jd);
    expect(defaultChannel(all, [on("tb", "jd")], "xy")).toBe(tb);
  });
  it("没写渠道、还没选件、几件挂得不一样：用上次的，没有就第一个", () => {
    expect(defaultChannel(all, [on()], "jd")).toBe(jd);
    expect(defaultChannel(all, [], "")).toBe(xy);
    expect(defaultChannel(all, [on("tb"), on("jd")], "gone")).toBe(xy);
    expect(defaultChannel([], [on("tb")], "tb")).toBeUndefined();
  });
});
