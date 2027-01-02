import { describe, expect, it } from "vitest";
import { describeCny, formatCny } from "../src/lib/fxApi.ts";
import { formatMoney } from "../src/lib/ticketTitle.ts";

// The formatters are now built once per module; the text must not change.
describe("shared money formatters", () => {
  it("formatCny keeps two decimals and grouping", () => {
    expect(formatCny(1234.5)).toBe("¥1,234.50");
    expect(formatCny("0")).toBe("¥0.00");
    expect(formatCny("abc")).toBe("—");
  });

  it("describeCny uses the same format", () => {
    expect(describeCny({ cny: "126", rateSource: "live", rateDay: "2026-12-09" } as never, Date.parse("2026-12-15T00:00:00Z"))).toBe(
      "≈ ¥126.00（12-09 汇率）",
    );
  });

  it("formatMoney: yen without decimals, dollars with two", () => {
    expect(formatMoney(1980, "JPY")).toBe("¥1,980");
    expect(formatMoney("18", "USD")).toBe("$18.00");
    expect(formatMoney(5, "GBP")).toBe("GBP 5.00");
  });
});
