import { describe, expect, it } from "vitest";
import { dateTimeFormat, numberFormat } from "../src/lib/intlCache.ts";
import { formatMoney } from "../src/lib/ticketTitle.ts";

describe("intlCache", () => {
  it("returns one formatter per locale + options", () => {
    const a = numberFormat("zh-CN", { maximumFractionDigits: 0 });
    expect(numberFormat("zh-CN", { maximumFractionDigits: 0 })).toBe(a);
    expect(numberFormat("zh-CN", { maximumFractionDigits: 2 })).not.toBe(a);
    const d = dateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric" });
    expect(dateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric" })).toBe(d);
  });

  it("formatMoney output is unchanged", () => {
    expect(formatMoney(12345, "JPY")).toBe("¥12,345");
    expect(formatMoney("219.9", "USD")).toBe("$219.90");
    expect(formatMoney(1000, "EUR")).toBe("€1,000.00");
    expect(formatMoney(5, "KRW")).toBe("KRW 5");
    expect(formatMoney("USD 9.99", "USD")).toBe("USD 9.99");
  });
});
