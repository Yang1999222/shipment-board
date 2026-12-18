/** v2.59.0 更多服务商：预设、自己加的提供方、数据发往、下拉分组。 */
import { describe, expect, it } from "vitest";
import {
  AI_PROVIDERS,
  AI_REGION_LABEL,
  PRESET_PROVIDERS,
  groupModelOptions,
  isCompatProvider,
  isCustomProvider,
  modelLabel,
  modelOptions,
  parseModelRef,
  type ProviderAvailability,
} from "../src/lib/aiCatalog.ts";

const m = (name: string, tools = true) => ({ name, tools, inCny: 0, outCny: 0 });

describe("更多服务商", () => {
  it("通义千问 / Kimi / 智谱是预设：官方地址、官网价格页、境内；不预填模型", () => {
    for (const id of ["qwen", "kimi", "zhipu"] as const) {
      expect(PRESET_PROVIDERS[id].baseUrl).toMatch(/^https:\/\//);
      expect(PRESET_PROVIDERS[id].pricingUrl).toMatch(/^https:\/\//);
      expect(PRESET_PROVIDERS[id].models).toEqual([]);
      expect(AI_PROVIDERS.find((p) => p.id === id)?.region).toBe("cn");
      expect(isCompatProvider(id)).toBe(true);
    }
    expect(AI_PROVIDERS.find((p) => p.id === "anthropic")?.region).toBe("intl");
    expect(AI_PROVIDERS.find((p) => p.id === "ollama")?.region).toBe("local");
    expect(AI_REGION_LABEL.local).toBe("仅本机");
    expect(modelLabel("kimi:demo-model")).toBe("Kimi · demo-model");
  });

  it("自己加的提供方：custom-xxxx 才算；模型写法照旧", () => {
    expect(isCustomProvider("custom-a1b2c3")).toBe(true);
    expect(isCustomProvider("custom-AB")).toBe(false);
    expect(isCustomProvider("custom-../x")).toBe(false);
    expect(parseModelRef("custom-a1b2c3:demo/model:7b")).toEqual({ provider: "custom-a1b2c3", model: "demo/model:7b" });
    expect(parseModelRef("custom-x:demo")).toBeNull();
    expect(parseModelRef("qwen:demo-plus")).toEqual({ provider: "qwen", model: "demo-plus" });
  });

  it("可选模型带服务商名；下拉按服务商分组、没配好的不列（选着的照列）", () => {
    const av: ProviderAvailability = {
      anthropic: false,
      compat: [
        { id: "kimi", name: "Kimi", ready: true, models: [m("demo-k1"), m("demo-k2", false)] },
        { id: "custom-a1b2c3", name: "Demo 内网", ready: true, models: [m("demo-local-1")] },
        { id: "zhipu", name: "智谱", ready: false, models: [m("demo-z1")] },
      ],
      ollama: { ready: false, models: [] },
    };
    const opts = modelOptions(av, "chat");
    expect(opts.find((o) => o.ref === "custom-a1b2c3:demo-local-1")?.label).toBe("Demo 内网 · demo-local-1");
    expect(opts.find((o) => o.ref === "kimi:demo-k2")?.disabledReason).toBe("这个模型不支持工具调用");
    const groups = groupModelOptions(opts);
    expect(groups.map((g) => g.label)).toEqual(["Kimi", "Demo 内网"]);
    expect(groups[0]!.options.map((o) => o.ref)).toEqual(["kimi:demo-k1", "kimi:demo-k2"]);
    const kept = groupModelOptions(opts, ["zhipu:demo-z1"]);
    expect(kept.map((g) => g.label)).toEqual(["Kimi", "Demo 内网", "智谱"]);
  });
});
