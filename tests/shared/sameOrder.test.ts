/** v3.7 两张单是不是同一单。单号全是编的。 */
import { describe, expect, it } from "vitest";
import { decideMatch } from "../../src/domain/match.ts";
import { findSameOrders, sameOrderKey } from "../../shared/domain/sameOrder.ts";

const NO = "250-9200001-1000001";

describe("sameOrderKey", () => {
  it("带前缀、带看不见的字符、站点写法不同，都是同一单", () => {
    const key = sameOrderKey({ platform: "Amazon.co.jp", orderNo: NO });
    expect(key).toBeTruthy();
    for (const orderNo of [`订单编号 ${NO}`, `\u202b${NO}\u202c`, `Order # ${NO}`, "250 - 9200001 - 1000001"])
      for (const platform of ["Amazon.co.jp", "日本亚马逊", "Amazon.de", "亚马逊", "邮件导入", ""]) expect(sameOrderKey({ platform, orderNo }), `${platform} ${orderNo}`).toBe(key);
  });
  it("人为分的包裹、别的平台、太短的号不算", () => {
    const key = sameOrderKey({ platform: "Amazon.co.jp", orderNo: NO });
    expect(sameOrderKey({ platform: "Amazon.co.jp", orderNo: `${NO}-1` })).not.toBe(key);
    expect(sameOrderKey({ platform: "Demo Shop", orderNo: NO })).not.toBe(key);
    expect(sameOrderKey({ platform: "Demo Shop", orderNo: "A12" })).toBe("");
    expect(sameOrderKey({ platform: "", orderNo: "DEMO-778899" })).toBe("");
    expect(sameOrderKey({ platform: "Demo Shop", orderNo: "DEMO-778899" })).toBe(sameOrderKey({ platform: "demo shop", orderNo: "订单编号：demo 778899" }));
  });
});

describe("findSameOrders", () => {
  it("别的平台写了不同账号的不算；亚马逊不看账号；拆分新建的让位给没拆的", () => {
    const shop = { platform: "Demo Shop", orderNo: "DEMO-778899" };
    expect(findSameOrders({ ...shop, accountKey: "a" }, [{ ...shop, accountKey: "b" }])).toEqual([]);
    expect(findSameOrders({ ...shop, accountKey: "a" }, [shop])).toHaveLength(1);
    const amazon = { platform: "Amazon.co.jp", orderNo: NO };
    expect(findSameOrders({ ...amazon, accountKey: "a" }, [{ ...amazon, accountKey: "b" }])).toHaveLength(1);
    const split = { ...amazon, accountKey: "review|split|x" };
    expect(findSameOrders(amazon, [split, amazon])).toEqual([amazon]);
    expect(findSameOrders(amazon, [split])).toEqual([split]);
  });
});

describe("decideMatch", () => {
  const c = (orderId: string, orderNo: string, platform = "Amazon.co.jp") => ({ id: orderId, mergeKey: `${platform}｜${orderNo}`, orderNo, platform });
  it("旧单的单号没清过也认得出；对上两张就进核实队列", () => {
    expect(decideMatch({ platform: "Amazon.co.jp", orderNo: NO, existing: [c("a", `订单编号 ${NO}`)] as never })).toMatchObject({ result: "update", targetId: "a" });
    expect(decideMatch({ platform: "Demo Shop", orderNo: "DEMO-778899", existing: [c("b", "订单编号：DEMO-778899", "demo shop")] as never })).toMatchObject({ result: "update", targetId: "b", reason: "same_order_no" });
    expect(decideMatch({ platform: "Amazon.co.jp", orderNo: NO, existing: [c("a", `订单编号 ${NO}`), c("b", `\u202b${NO}`)] as never })).toMatchObject({ result: "review", reason: "ambiguous_duplicates" });
    expect(decideMatch({ platform: "Amazon.co.jp", orderNo: NO, existing: [c("a", `${NO}-1`)] as never })).toMatchObject({ result: "create" });
  });
});
