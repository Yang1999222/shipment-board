import { describe, expect, it } from "vitest";
import {
  classifyMail,
  isActionableMailClassification,
} from "../../src/domain/classify.ts";

describe("classifyMail (P2-2 rules-first)", () => {
  it("keeps Amazon 已发货 even when body has unsubscribe", () => {
    expect(
      classifyMail({
        subject: "已发货：“ELECOM 鼠标”",
        bodyText: "您的包裹已发出。如不想再收到邮件请 unsubscribe。",
      }),
    ).toBe("shipment");
  });

  it("classifies 已订购 / Ordered / 配送途中 as logistics", () => {
    expect(
      classifyMail({ subject: "已订购：“GARMIN Index S2 Smart Scale”" }),
    ).toBe("order");
    expect(
      classifyMail({ subject: "Ordered: ‘Elgato 4K Pro Internal...’" }),
    ).toBe("order");
    expect(
      classifyMail({
        subject: "配送途中： 订单编号 250-2042492-7099859",
        bodyText: "亚马逊配送中",
      }),
    ).toBe("tracking");
  });

  it("classifies consolidation / payment", () => {
    expect(
      classifyMail({ subject: "货件可进行集运操作提示", bodyText: "Buy&Ship" }),
    ).toBe("consolidation");
    expect(
      classifyMail({ subject: "您的银联卡提现有更新", bodyText: "信用管家" }),
    ).toBe("payment");
  });

  it("drops marketing / review / lottery into non_logistics", () => {
    const cases: { subject: string; bodyText: string }[] = [
      { subject: "Up to 25% off AI glasses ends soon", bodyText: "unsubscribe" },
      { subject: "4 days left to save 60%", bodyText: "unsubscribe" },
      { subject: "【积分返还活动大抽奖】中奖通知", bodyText: "中奖" },
      {
        subject: "demo, 这件商品达到您的预期了吗？请到亚马逊评论吧！",
        bodyText: "评论",
      },
      {
        subject: "购物车好物尽数留存，还给您准备了额外惊喜",
        bodyText: "惊喜",
      },
      { subject: "会员日促销｜全场优惠券待领取", bodyText: "unsubscribe" },
      {
        subject: "Your 50% Off Won't Last Past Tomorrow",
        bodyText:
          "Your Sunday checklist: pick your device, add your extras, and start Monday with it order today.",
      },
      {
        subject: "[LIMITED RESTOCK] Don't Miss Out Again",
        bodyText: "Your Account is Secure. Complete your order history later.",
      },
      {
        subject: "【明日まで⏰！】リーベイツブラックフライデー✨人気ストアが参加中！",
        bodyText: "キャンペーン特典情報をお届けします。",
      },
      {
        subject: "Qoo10やマウスコンピューターなど！今週のおすすめストアをご紹介✨",
        bodyText: "お得な情報をお届けします。",
      },
    ];
    for (const c of cases) {
      expect(classifyMail(c), c.subject).toBe("non_logistics");
    }
  });

  it("marks logistics buckets actionable", () => {
    for (const c of [
      "order",
      "shipment",
      "tracking",
      "consolidation",
      "action_required",
    ] as const) {
      expect(isActionableMailClassification(c)).toBe(true);
    }
    expect(isActionableMailClassification("payment")).toBe(false);
  });
});
