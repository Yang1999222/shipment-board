import { describe, expect, it } from "vitest";
import {
  isPlausibleItemName,
  sanitizeDisplayName,
} from "../src/lib/displayName.ts";

describe("displayName", () => {
  it("accepts short product titles and brand dots", () => {
    expect(isPlausibleItemName("ELECOM 鼠标 无线")).toBe(true);
    expect(isPlausibleItemName("Acme Fit Band")).toBe(true);
    expect(
      isPlausibleItemName(
        "Acme.Net AX6000 Home 2 Wi-Fi 6 Gaming Router x 2.5G Ports",
      ),
    ).toBe(true);
  });

  it("accepts long Amazon-style product titles", () => {
    const long =
      "Acme Smart Ring 2 Smart Ring - Black - Size 7 - Fitness & Sleep Tracker World’s Smallest Smart Ring with Continuous Heart Rate";
    expect(isPlausibleItemName(long)).toBe(true);
  });

  it("rejects email-body refund prose", () => {
    const polluted =
      "，可以在配送时拒收包裹，包裹将自动退回仓库并处理退款。请注意，由于是个人原因退货，退款金额将扣除已支付的运费，仅退回商品金额。 如有其他问题，欢迎随时联系我们。";
    expect(isPlausibleItemName(polluted)).toBe(false);
    expect(sanitizeDisplayName(polluted, "Amazon.co.jp｜250-1")).toBe(
      "Amazon.co.jp｜250-1",
    );
  });

  it("rejects leading punctuation fragments", () => {
    expect(isPlausibleItemName("，请登录账户查看")).toBe(false);
  });

  it("rejects mid-sentence email body and payment subjects", () => {
    expect(
      isPlausibleItemName(
        "后，我们已从您的余额中扣除另一笔订单的合作伙伴积分，因此您的合作伙伴积分余额可能不足以支付该订单。",
      ),
    ).toBe(false);
    expect(
      isPlausibleItemName("Did your recent Amazon order meet your expectations?"),
    ).toBe(false);
    expect(isPlausibleItemName("Payment declined: Update your payment method")).toBe(
      false,
    );
    expect(
      sanitizeDisplayName(
        "后，我们已从您的余额中扣除另一笔订单的合作伙伴积分",
        "Amazon.co.jp｜250-3768719-8919021",
      ),
    ).toBe("Amazon.co.jp｜250-3768719-8919021");
  });
});
