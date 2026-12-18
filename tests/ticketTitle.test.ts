import { describe, expect, it } from "vitest";
import {
  extractProductName,
  formatMoney,
  resolveTicketTitle,
} from "../src/lib/ticketTitle.ts";

describe("extractProductName", () => {
  it("takes the product segment before Notion pipes", () => {
    expect(
      extractProductName(
        "Fitness Trackers｜Amazon.com｜112-4516948-1234567",
      ),
    ).toBe("Fitness Trackers");
  });

  it("keeps a plain product note", () => {
    expect(extractProductName("ELECOM 无线鼠标")).toBe("ELECOM 无线鼠标");
  });

  it("rejects email-body pollution", () => {
    expect(
      extractProductName(
        "可以在配送时拒收包裹，包裹将自动退回仓库并处理退款。请注意，由于是个人原因退货。",
      ),
    ).toBe("");
  });
});

describe("resolveTicketTitle", () => {
  it("prefers item name over notes over platform｜order", () => {
    expect(
      resolveTicketTitle({
        itemName: "Whoop 4.0",
        notes: "忽略我",
        platform: "Amazon.co.jp",
        orderNo: "503-1",
      }).title,
    ).toBe("Whoop 4.0");

    expect(
      resolveTicketTitle({
        notes: "Acme Fit Band｜Amazon.com｜112-1",
        platform: "Amazon.com",
        orderNo: "112-1",
      }).title,
    ).toBe("Acme Fit Band");

    expect(
      resolveTicketTitle({
        platform: "Amazon.co.jp",
        orderNo: "503-9",
      }).title,
    ).toBe("Amazon.co.jp｜503-9");
  });

  it("truncates long product titles for the board", () => {
    const long =
      "Very Long Product Name That Should Be Truncated For Board Display Rows";
    const { title, product } = resolveTicketTitle({
      itemName: long,
      maxLen: 48,
    });
    expect(title.endsWith("…")).toBe(true);
    expect(title.length).toBe(48);
    expect(product).toBe(long);
  });

  it("keeps product empty when only platform｜order fallback exists", () => {
    const resolved = resolveTicketTitle({
      platform: "Amazon.co.jp",
      orderNo: "503-9",
      notes: "Payment declined: Update your information so we can ship your order.",
    });
    expect(resolved.title).toBe("Amazon.co.jp｜503-9");
    expect(resolved.product).toBe("");
  });
});

describe("formatMoney", () => {
  it("formats common currencies with symbols", () => {
    expect(formatMoney("219.99", "USD")).toBe("$219.99");
    expect(formatMoney("12800", "JPY")).toBe("¥12,800");
    expect(formatMoney(99.5, "CNY")).toBe("¥99.50");
    expect(formatMoney("", "USD")).toBe("");
  });

  it("passes through already-labeled amounts", () => {
    expect(formatMoney("USD 12.00", "USD")).toBe("USD 12.00");
    expect(formatMoney("$9.99")).toBe("$9.99");
  });
});
