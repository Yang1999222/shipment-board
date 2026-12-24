/** v3.7 同单号的包裹并成一个：运输段怎么接。 */
import { describe, expect, it } from "vitest";
import { joinLegs, type Leg } from "../../server/services/orders/mergeLegs.ts";

const legs = (...list: [string, string | null][]): Leg[] => list.map(([id, trackingNo], i) => ({ id, seq: i + 1, trackingNo }));

describe("joinLegs", () => {
  it("一样的对上，前面多走的一段插到前面", () => {
    const r = joinLegs(legs(["s1", "JD9300000001"]), legs(["a1", "DEMOLEG1"], ["a2", "jd-9300000001"]));
    expect(r.order).toEqual(["a1", "s1"]);
    expect([...r.twin]).toEqual([["a2", "s1"]]);
  });
  it("留下的一段都没有：整个接过来", () => {
    expect(joinLegs([], legs(["a1", "DEMOLEG1"], ["a2", "DEMOLEG2"])).order).toEqual(["a1", "a2"]);
  });
  it("后面多走的接在后面；没写单号的按第几段对", () => {
    expect(joinLegs(legs(["s1", "DEMOLEG1"]), legs(["a1", "DEMOLEG1"], ["a2", "DEMOLEG2"])).order).toEqual(["s1", "a2"]);
    const r = joinLegs(legs(["s1", null], ["s2", "DEMOLEG2"]), legs(["a1", "DEMOLEG1"], ["a2", "DEMOLEG2"]));
    expect(r.order).toEqual(["s1", "s2"]);
    expect(r.twin.get("a1")).toBe("s1");
  });
  it("中间缺的插在中间", () => {
    expect(joinLegs(legs(["s1", "DEMOLEG1"], ["s3", "DEMOLEG3"]), legs(["a1", "DEMOLEG1"], ["a2", "DEMOLEG2"], ["a3", "DEMOLEG3"])).order).toEqual(["s1", "a2", "s3"]);
  });
});
