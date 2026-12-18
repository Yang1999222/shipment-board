/** v2.53.0 AI 地基：模型列表、默认模型、费用、预算、脱敏。 */
import { describe, expect, it } from "vitest";
import {
  budgetState,
  callCostCny,
  defaultModelFor,
  keyTail,
  modelLabel,
  modelOptions,
  monthStartShanghai,
  nextMonthLabel,
  parseModelRef,
  redactContext,
  redactText,
  DEFAULT_PRIVACY,
  type ProviderAvailability,
} from "../src/lib/aiCatalog.ts";

const none: ProviderAvailability = {
  anthropic: false,
  compat: [],
  ollama: { ready: false, models: [] },
};

describe("模型", () => {
  it("模型写法 服务商:模型名，Ollama 模型名里可以有冒号", () => {
    expect(parseModelRef("anthropic:claude-opus-5-5")).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
    expect(parseModelRef("ollama:qwen3:8b")).toEqual({ provider: "ollama", model: "qwen3:8b" });
    expect(parseModelRef("foo:bar")).toBeNull();
    expect(parseModelRef("nocolon")).toBeNull();
    expect(modelLabel("deepseek:deepseek-v4-flash")).toBe("DeepSeek · deepseek-v4-flash");
    expect(modelLabel("gemini:gemini-3.8-flash")).toBe("Gemini · gemini-3.8-flash");
  });

  it("服务商没配好的模型置灰；对话助手要工具调用", () => {
    const av: ProviderAvailability = {
      ...none,
      anthropic: true,
      ollama: { ready: true, models: [{ name: "demo-local", tools: false, inCny: 0, outCny: 0 }] },
    };
    const chat = modelOptions(av, "chat");
    expect(chat.find((o) => o.ref === "anthropic:claude-opus-5-5")?.disabledReason).toBeNull();
    expect(chat.find((o) => o.ref === "ollama:demo-local")?.disabledReason).toBe("这个模型不支持工具调用");
    const off = modelOptions(none, "explain");
    expect(off.every((o) => o.disabledReason === "服务商还没配好")).toBe(true);
  });

  it("默认模型：有 Claude 用 Claude；只有 DeepSeek 用 DeepSeek；含地址的录入只自动选本地模型", () => {
    const claude = { ...none, anthropic: true };
    expect(defaultModelFor(claude, "explain")).toBe("anthropic:claude-opus-5-5");
    expect(defaultModelFor(claude, "translate")).toBe("anthropic:claude-haiku-5-5");
    expect(defaultModelFor(claude, "intake")).toBeNull();
    const ds: ProviderAvailability = {
      ...none,
      compat: [
        {
          id: "deepseek",
          name: "DeepSeek",
          ready: true,
          models: [
            { name: "deepseek-v4-flash", tools: true, inCny: 0, outCny: 0 },
            { name: "deepseek-v4-pro", tools: true, inCny: 0, outCny: 0 },
          ],
        },
      ],
    };
    expect(defaultModelFor(ds, "explain")).toBe("deepseek:deepseek-v4-pro");
    expect(defaultModelFor(ds, "classify")).toBe("deepseek:deepseek-v4-flash");
    const gm: ProviderAvailability = {
      ...none,
      compat: [
        {
          id: "gemini",
          name: "Gemini",
          ready: true,
          models: [
            { name: "gemini-3.8-flash", tools: true, inCny: 0, outCny: 0 },
            { name: "gemini-3.5-flash-lite", tools: true, inCny: 0, outCny: 0 },
          ],
        },
      ],
    };
    expect(defaultModelFor(gm, "explain")).toBe("gemini:gemini-3.8-flash");
    expect(defaultModelFor(gm, "translate")).toBe("gemini:gemini-3.5-flash-lite");
    const local = { ...none, ollama: { ready: true, models: [{ name: "demo-local", tools: false, inCny: 0, outCny: 0 }] } };
    expect(defaultModelFor(local, "intake")).toBe("ollama:demo-local");
    expect(defaultModelFor(none, "explain")).toBeNull();
  });
});

describe("费用与预算", () => {
  it("Claude 按美元标价折人民币；自填价格按人民币；本地模型 0", () => {
    expect(callCostCny("anthropic:claude-opus-5-5", { inputTokens: 1_000_000, outputTokens: 100_000 }, 7)).toEqual({ cny: 42, priced: true });
    const custom = { deepseek: [{ name: "deepseek-v4-flash", tools: true, inCny: 1, outCny: 2 }] };
    expect(callCostCny("deepseek:deepseek-v4-flash", { inputTokens: 500_000, outputTokens: 500_000 }, 7, custom)).toEqual({ cny: 1.5, priced: true });
    expect(callCostCny("openai:demo-model", { inputTokens: 1000, outputTokens: 1000 }, 7)).toEqual({ cny: 0, priced: false });
    expect(callCostCny("ollama:demo-local", { inputTokens: 1e6, outputTokens: 1e6 }, 7)).toEqual({ cny: 0, priced: true });
  });

  it("用到 80% 先提醒，100% 暂停；上限 0 = 不设", () => {
    expect(budgetState(46.2, 100).state).toBe("ok");
    expect(budgetState(80, 100).state).toBe("warn");
    expect(budgetState(100, 100).state).toBe("exhausted");
    expect(budgetState(999, 0).state).toBe("off");
  });

  it("按上海时间算月初，12 月之后是 1 月 1 日", () => {
    // 上海 12-01 07:00 = UTC 11-30 23:00
    expect(monthStartShanghai(new Date("2026-11-30T23:00:00Z")).toISOString()).toBe("2026-11-30T16:00:00.000Z");
    expect(nextMonthLabel(new Date("2026-12-16T04:00:00Z"))).toBe("1 月 1 日");
  });
});

describe("脱敏", () => {
  it("默认：去掉收件人、详细地址和金额，保留城市和商品名", () => {
    const out = redactContext(
      {
        trackingNo: "DEMO-INT-6083",
        recipientName: "演示 用户",
        recipientPhone: "13800000000",
        address: "Demo 路 1 号",
        city: "杭州",
        products: ["Acme 手环"],
        amount: "CNY 199",
        events: [{ at: "2026-12-14", text: "派送中，快递员电话 13900000000，demo@example.com" }],
      },
      DEFAULT_PRIVACY,
    );
    expect(out.recipientName).toBeUndefined();
    expect(out.recipientPhone).toBeUndefined();
    expect(out.address).toBeUndefined();
    expect(out.amount).toBeUndefined();
    expect(out.city).toBe("杭州");
    expect(out.products).toEqual(["Acme 手环"]);
    expect(out.events?.[0]?.text).toBe("派送中，快递员电话 [电话]，[邮箱]");
  });

  it("全部放开时原样发送", () => {
    const all = { hideRecipient: false, cityOnly: false, allowProductName: true, allowAmount: true };
    expect(redactText("电话 13800000000", all)).toBe("电话 13800000000");
    // v2.55.0 单号不当电话
    for (const no of ["1234567890", "1Z999AA10123456784", "123456789012", "DEMO-INT-6083", "SF1234567890123"]) {
      expect(redactText(`单号 ${no}`, DEFAULT_PRIVACY)).toBe(`单号 ${no}`);
    }
    expect(redactText("客服 (555) 010-0000 / 555-010-0000 / +86 13800001111 / +8613800001111", DEFAULT_PRIVACY)).toBe("客服 [电话] / [电话] / [电话] / [电话]");
    expect(redactContext({ amount: "1", address: "a" }, all)).toEqual({ amount: "1", address: "a" });
  });

  it("Key 只露尾号", () => {
    expect(keyTail("sk-demo-000000007Q2c")).toBe("••••7Q2c");
    expect(keyTail("short")).toBe("••••");
    expect(keyTail(null)).toBeNull();
  });
});
