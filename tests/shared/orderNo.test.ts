import { describe, expect, it } from "vitest";
import { platformKey, platformName } from "../../shared/domain/names.ts";
import { cleanOrderNo, orderNoKey } from "../../shared/domain/orderNo.ts";

describe("订单号认法", () => {
  const no = "250-1111111-2222222";
  it.each([no, `订单编号 ${no}`, `订单编号 \u202b${no}`, `\u202b${no}\u202c`, `Order # ${no}`, `Order No. ${no}`, `注文番号：${no}`, "250–1111111–2222222", `Bestellnummer: ${no}`])("%s 认成同一个", (raw) => {
    expect(cleanOrderNo(raw)).toBe(no);
    expect(orderNoKey(raw)).toBe(orderNoKey(no));
  });
  it("人为加的「-1」分包裹后缀不丢，不当成同一单", () => {
    expect(cleanOrderNo(`${no}-1`)).toBe(`${no}-1`);
    expect(orderNoKey(`${no}-1`)).not.toBe(orderNoKey(no));
  });
  it("别家的号只去前缀；没有数字的、太短的不参与比较", () => {
    expect(cleanOrderNo("订单号：DEMO-7788")).toBe("DEMO-7788");
    expect(cleanOrderNo("Order")).toBe("Order");
    expect(cleanOrderNo("  ")).toBe("");
    expect(orderNoKey("12")).toBe("");
    expect(orderNoKey("demo 7788")).toBe(orderNoKey("DEMO-7788"));
  });
});

it("平台写法统一", () => {
  expect([platformName("amazon.co.jp"), platformName("日亚"), platformName(" Amazon.co.jp ")]).toEqual(["Amazon.co.jp", "Amazon.co.jp", "Amazon.co.jp"]);
  expect(platformName("Demo  Shop")).toBe("Demo Shop");
  expect(platformKey("DemoShop")).toBe(platformKey("Demo Shop"));
});
