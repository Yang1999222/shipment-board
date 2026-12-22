/**
 * v2.53.0 AI 助手 · 地基：服务商、模型、功能、价格、脱敏规则（页面和服务端共用的纯函数）。
 *
 * 模型写成 `<服务商>:<模型名>`，如 `anthropic:claude-opus-5-5`、`openai:deepseek-chat`、
 * `ollama:qwen3:8b`（冒号后面全是模型名）。
 *
 * 价格：Claude 按 Anthropic 官方 API 标价（美元 / 百万 token），记账时按当天汇率折成人民币；
 * OpenAI 兼容接口的价格由你在设置页填（人民币 / 百万 token，不填按 0 计并标「未填价格」）；
 * 本地模型不计费。
 */

/** v2.59.0 预设服务商（地址预填、只填 Key）：DeepSeek、Gemini、通义千问、Kimi、智谱。 */
export const PRESET_IDS = ["deepseek", "gemini", "qwen", "kimi", "zhipu"] as const;
export type PresetProviderId = (typeof PRESET_IDS)[number];
/** v2.59.0「＋ 添加提供方」自己加的 OpenAI 兼容接口：custom-xxxxxx */
export type CustomProviderId = `custom-${string}`;
export const CUSTOM_ID_RE = /^custom-[a-z0-9]{4,12}$/;
export const CUSTOM_PROVIDER_MAX = 5;
export const isCustomProvider = (id: string): id is CustomProviderId => CUSTOM_ID_RE.test(id);

export type AiProviderId = "anthropic" | PresetProviderId | "openai" | "ollama" | CustomProviderId;

/** v2.59.0 数据发往哪里：境内 / 境外 / 仅本机 / 没标 */
export type AiRegion = "cn" | "intl" | "local" | "unknown";
export const AI_REGION_LABEL: Record<AiRegion, string> = { cn: "境内", intl: "境外", local: "仅本机", unknown: "未标注" };
export const AI_REGIONS: AiRegion[] = ["cn", "intl", "local", "unknown"];

export const AI_PROVIDERS: { id: Exclude<AiProviderId, CustomProviderId>; name: string; hint: string; region: AiRegion }[] = [
  { id: "anthropic", name: "Claude（Anthropic）", hint: "填 Anthropic API Key（sk-ant-…），在 console.anthropic.com 生成。", region: "intl" },
  { id: "deepseek", name: "DeepSeek", hint: "填 DeepSeek API Key，在 platform.deepseek.com 生成；接口地址已预填。", region: "cn" },
  { id: "gemini", name: "Gemini（Google）", hint: "填 Gemini API Key，在 Google AI Studio（aistudio.google.com）生成；接口地址已预填。", region: "intl" },
  {
    id: "qwen",
    name: "通义千问（阿里云百炼）",
    hint: "填阿里云百炼的 API Key（bailian.console.aliyun.com 生成）；接口地址已预填北京地域，用别的地域或业务空间专属地址可以改。模型名照百炼模型列表填。",
    region: "cn",
  },
  { id: "kimi", name: "Kimi（月之暗面）", hint: "填 Kimi 开放平台的 API Key（platform.kimi.com 生成）；接口地址已预填，可以「拉取模型列表」选模型。", region: "cn" },
  { id: "zhipu", name: "智谱 GLM", hint: "填智谱开放平台的 API Key（bigmodel.cn 用户中心生成）；接口地址已预填。模型名照智谱文档填。", region: "cn" },
  { id: "openai", name: "OpenAI 兼容接口", hint: "支持自定义 Base URL 与 API Key，用于接入兼容接口。新加的接口请用「＋ 添加提供方」。", region: "unknown" },
  { id: "ollama", name: "本地模型（Ollama）", hint: "本机运行的 Ollama，数据不出本机，不计费。", region: "local" },
];

export const isKnownProvider = (id: string): id is AiProviderId => AI_PROVIDERS.some((p) => p.id === id) || isCustomProvider(id);

export type ClaudeModel = { id: string; name: string; short: string; inUsd: number; outUsd: number };

/** Anthropic 官方标价（美元 / 百万 token）。 */
export const CLAUDE_MODELS: ClaudeModel[] = [
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", short: "Opus 5.5", inUsd: 4, outUsd: 20 },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", short: "Sonnet 5.5", inUsd: 2, outUsd: 10 },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", short: "Haiku 5.5", inUsd: 0.1, outUsd: 0.5 },
];

export type AiFeatureId = "explain" | "chat" | "translate" | "classify" | "intake" | "summary";

export const AI_FEATURES: {
  id: AiFeatureId;
  label: string;
  /** 需要工具调用（对话助手要查包裹） */
  needsTools: boolean;
  /** 内容含收件地址：默认走本地模型，选云端时提示 */
  sensitive: boolean;
  /** 有服务商时的默认模型（按顺序找第一个能用的） */
  prefer: string[];
}[] = [
  { id: "explain", label: "轨迹解读", needsTools: false, sensitive: false, prefer: ["anthropic:claude-opus-5-5", "deepseek:deepseek-v4-pro", "gemini:gemini-3.8-flash"] },
  { id: "chat", label: "对话助手", needsTools: true, sensitive: false, prefer: ["anthropic:claude-opus-5-5", "deepseek:deepseek-v4-pro", "gemini:gemini-3.8-flash"] },
  { id: "translate", label: "外文轨迹翻译", needsTools: false, sensitive: false, prefer: ["anthropic:claude-haiku-5-5", "deepseek:deepseek-v4-flash", "gemini:gemini-3.5-flash-lite"] },
  { id: "classify", label: "货物分类建议", needsTools: false, sensitive: false, prefer: ["anthropic:claude-haiku-5-5", "deepseek:deepseek-v4-flash", "gemini:gemini-3.5-flash-lite"] },
  { id: "intake", label: "含地址的识别录入", needsTools: false, sensitive: true, prefer: ["ollama:*"] },
  // 数字由代码算好、写完还要核对，便宜的模型就够
  { id: "summary", label: "每日 / 每周小结", needsTools: false, sensitive: false, prefer: ["anthropic:claude-haiku-5-5", "deepseek:deepseek-v4-flash", "gemini:gemini-3.5-flash-lite"] },
];

/** DeepSeek：官方 OpenAI 格式接口地址和现行模型（v4；旧名 deepseek-chat / deepseek-reasoner 已停用）。价格由你按官网填。 */
export const DEEPSEEK_BASE_URL = "https://api.deepseek.com";
export const DEEPSEEK_PRICING_URL = "https://api-docs.deepseek.com/zh-cn/quick_start/pricing";
export const DEEPSEEK_DEFAULT_MODELS = ["deepseek-v4-flash", "deepseek-v4-pro"];

/**
 * v2.54.0 Gemini：Google 官方的 OpenAI 格式接口。预填 Google 文档里标「Stable」的 Flash 和 Flash-Lite；
 * Pro（3.1 Pro）还是预览版、Gemini 4 没标状态，不预填，想用自己加。价格由你按官网填。
 */
export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
export const GEMINI_PRICING_URL = "https://ai.google.dev/gemini-api/docs/pricing";
export const GEMINI_DEFAULT_MODELS = ["gemini-3.8-flash", "gemini-3.5-flash-lite"];

/** 走 OpenAI 格式 /chat/completions 的服务商（自己填模型名和价格）。 */
export const COMPAT_PROVIDERS = [...PRESET_IDS, "openai"] as const;
export type CompatProviderId = PresetProviderId | "openai" | CustomProviderId;
export const isCompatProvider = (id: string): id is CompatProviderId => (COMPAT_PROVIDERS as readonly string[]).includes(id) || isCustomProvider(id);

/**
 * 预设好地址的兼容服务商：只填 Key 就能用。
 * v2.59.0 通义千问 / Kimi / 智谱不预填模型（版本换得快，写死了容易过时）：填 Key 后「拉取模型列表」或照官网填。
 * 价格页都是官网的；价格由你自己填（人民币 / 百万 token）。
 */
export const PRESET_PROVIDERS: Record<PresetProviderId, { name: string; baseUrl: string; models: string[]; pricingUrl: string }> = {
  deepseek: { name: "DeepSeek", baseUrl: DEEPSEEK_BASE_URL, models: DEEPSEEK_DEFAULT_MODELS, pricingUrl: DEEPSEEK_PRICING_URL },
  gemini: { name: "Gemini", baseUrl: GEMINI_BASE_URL, models: GEMINI_DEFAULT_MODELS, pricingUrl: GEMINI_PRICING_URL },
  qwen: { name: "通义千问", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", models: [], pricingUrl: "https://help.aliyun.com/zh/model-studio/model-pricing" },
  kimi: { name: "Kimi", baseUrl: "https://api.moonshot.cn/v1", models: [], pricingUrl: "https://platform.kimi.com/docs/pricing/chat" },
  zhipu: { name: "智谱", baseUrl: "https://open.bigmodel.cn/api/paas/v4", models: [], pricingUrl: "https://docs.bigmodel.cn/cn/guide/start/pricing" },
};
export const isPresetProvider = (id: string): id is PresetProviderId => (PRESET_IDS as readonly string[]).includes(id);

export type AiSource = "settings" | "drawer" | "detail" | "brief" | "intake" | "translate" | "analysis";

export const AI_SOURCE_LABEL: Record<AiSource, string> = {
  settings: "设置 · 测试连接",
  drawer: "对话抽屉",
  detail: "运单详情 · AI 解读",
  brief: "每日 / 每周小结",
  intake: "录入与运维",
  translate: "翻译",
  analysis: "AI 分析",
};

/** 自定义模型（OpenAI 兼容 / Ollama）：名字 + 能不能调工具 + 价格（人民币 / 百万 token）。 */
export type CustomModel = { name: string; tools: boolean; inCny: number; outCny: number };

export type AiModelOption = {
  ref: string;
  provider: AiProviderId;
  model: string;
  label: string;
  tools: boolean;
  /** 不能选的原因（服务商没配好 / 不支持工具调用） */
  disabledReason: string | null;
};

export function parseModelRef(ref: string): { provider: AiProviderId; model: string } | null {
  const i = ref.indexOf(":");
  if (i <= 0) return null;
  const provider = ref.slice(0, i) as AiProviderId;
  const model = ref.slice(i + 1);
  if (!model || !isKnownProvider(provider)) return null;
  return { provider, model };
}

export function modelLabel(ref: string | null | undefined): string {
  if (!ref) return "—";
  const p = parseModelRef(ref);
  if (!p) return ref;
  if (p.provider === "anthropic") return CLAUDE_MODELS.find((m) => m.id === p.model)?.name ?? p.model;
  if (p.provider === "ollama") return `本地模型 · ${p.model}`;
  if (isPresetProvider(p.provider)) return `${PRESET_PROVIDERS[p.provider].name} · ${p.model}`;
  return p.model;
}

export function modelShort(ref: string | null | undefined): string {
  if (!ref) return "—";
  const p = parseModelRef(ref);
  if (!p) return ref;
  if (p.provider === "anthropic") return CLAUDE_MODELS.find((m) => m.id === p.model)?.short ?? p.model;
  if (p.provider === "ollama") return "本地模型";
  return p.model;
}

/** 服务商现在的情况（页面和服务端都按这个列可选模型）。v2.59.0 兼容接口统一放进 compat（预设、旧的兼容接口、自己加的）。 */
export type CompatAvailability = { id: CompatProviderId; name: string; ready: boolean; models: CustomModel[] };
export type ProviderAvailability = {
  anthropic: boolean;
  compat: CompatAvailability[];
  ollama: { ready: boolean; models: CustomModel[] };
};

/** 有没有哪家配好了 */
export const anyReady = (av: ProviderAvailability) => av.anthropic || av.ollama.ready || av.compat.some((c) => c.ready);

/** 某项功能可选的模型；不能用的也列出来（置灰并说明原因）。 */
export function modelOptions(av: ProviderAvailability, feature: AiFeatureId): AiModelOption[] {
  const f = AI_FEATURES.find((x) => x.id === feature)!;
  const out: AiModelOption[] = [];
  const reason = (ready: boolean, tools: boolean) =>
    !ready ? "服务商还没配好" : f.needsTools && !tools ? "这个模型不支持工具调用" : null;
  for (const m of CLAUDE_MODELS) {
    out.push({ ref: `anthropic:${m.id}`, provider: "anthropic", model: m.id, label: m.name, tools: true, disabledReason: reason(av.anthropic, true) });
  }
  for (const c of av.compat) {
    for (const m of c.models) {
      out.push({
        ref: `${c.id}:${m.name}`,
        provider: c.id,
        model: m.name,
        label: c.id === "openai" ? m.name : `${c.name} · ${m.name}`,
        tools: m.tools,
        disabledReason: reason(c.ready, m.tools),
      });
    }
  }
  for (const m of av.ollama.models) {
    out.push({ ref: `ollama:${m.name}`, provider: "ollama", model: m.name, label: `本地模型 · ${m.name}`, tools: m.tools, disabledReason: reason(av.ollama.ready, m.tools) });
  }
  return out;
}

/** v2.59.0 下拉框按服务商分组；没配好的服务商不列（选着的除外） */
export function groupModelOptions(options: AiModelOption[], keep: (string | null)[] = []): { label: string; options: AiModelOption[] }[] {
  const out: { label: string; options: AiModelOption[] }[] = [];
  for (const o of options) {
    if (o.disabledReason === "服务商还没配好" && !keep.includes(o.ref)) continue;
    const label = groupLabel(o);
    const g = out.find((x) => x.label === label);
    if (g) g.options.push(o);
    else out.push({ label, options: [o] });
  }
  return out;
}

function groupLabel(o: AiModelOption): string {
  if (o.provider === "anthropic") return "Claude";
  if (o.provider === "ollama") return "本地模型";
  if (o.provider === "openai") return "OpenAI 兼容接口";
  const dot = o.label.indexOf(" · ");
  return dot > 0 ? o.label.slice(0, dot) : o.provider;
}

/** 没选过模型时的默认：按功能偏好找第一个能用的，再退到任意能用的。 */
export function defaultModelFor(av: ProviderAvailability, feature: AiFeatureId): string | null {
  const opts = modelOptions(av, feature).filter((o) => !o.disabledReason);
  const f = AI_FEATURES.find((x) => x.id === feature)!;
  for (const want of f.prefer) {
    if (want.endsWith(":*")) {
      const hit = opts.find((o) => o.provider === want.slice(0, -2));
      if (hit) return hit.ref;
    } else if (opts.some((o) => o.ref === want)) return want;
  }
  if (f.sensitive) {
    // 含地址的录入：没有本地模型就不自动选云端，留给你决定
    return null;
  }
  return opts[0]?.ref ?? null;
}

/** 一次调用的费用（人民币）。usdToCny：1 美元换多少人民币。 */
export function callCostCny(
  ref: string,
  usage: { inputTokens: number; outputTokens: number },
  usdToCny: number,
  customModels: Partial<Record<string, CustomModel[]>> = {},
): { cny: number; priced: boolean } {
  const p = parseModelRef(ref);
  if (!p || p.provider === "ollama") return { cny: 0, priced: true };
  if (p.provider === "anthropic") {
    const m = CLAUDE_MODELS.find((x) => x.id === p.model);
    if (!m) return { cny: 0, priced: false };
    const usd = (usage.inputTokens * m.inUsd + usage.outputTokens * m.outUsd) / 1_000_000;
    return { cny: round4(usd * usdToCny), priced: true };
  }
  const c = (customModels[p.provider] ?? []).find((x) => x.name === p.model);
  if (!c || (!c.inCny && !c.outCny)) return { cny: 0, priced: false };
  return { cny: round4((usage.inputTokens * c.inCny + usage.outputTokens * c.outCny) / 1_000_000), priced: true };
}

function round4(n: number) {
  return Math.round(n * 10_000) / 10_000;
}

// ── 预算 ────────────────────────────────────────────────────────────────

export type BudgetState = "ok" | "warn" | "exhausted" | "off";

/** monthlyCny = 0 表示不设上限。warnAt：用到几成先提醒（默认 0.8）。 */
export function budgetState(spentCny: number, monthlyCny: number, warnAt = 0.8): { state: BudgetState; ratio: number } {
  if (!monthlyCny || monthlyCny <= 0) return { state: "off", ratio: 0 };
  const ratio = spentCny / monthlyCny;
  if (ratio >= 1) return { state: "exhausted", ratio };
  if (ratio >= warnAt) return { state: "warn", ratio };
  return { state: "ok", ratio };
}

/** 下个月 1 日（上海时间），预算自动恢复的那天，如「1 月 1 日」。 */
export function nextMonthLabel(now: Date = new Date()): string {
  const sh = new Date(now.getTime() + 8 * 3_600_000);
  const m = sh.getUTCMonth() + 1;
  return `${m === 12 ? 1 : m + 1} 月 1 日`;
}

/** 本月 1 日 0 点（上海时间）对应的 UTC 时刻。 */
export function monthStartShanghai(now: Date = new Date()): Date {
  const sh = new Date(now.getTime() + 8 * 3_600_000);
  return new Date(Date.UTC(sh.getUTCFullYear(), sh.getUTCMonth(), 1) - 8 * 3_600_000);
}

// ── 隐私与脱敏 ──────────────────────────────────────────────────────────

export type AiPrivacy = {
  /** 隐藏收件人姓名与电话 */
  hideRecipient: boolean;
  /** 隐藏详细地址只保留城市 */
  cityOnly: boolean;
  /** 允许发送商品名 */
  allowProductName: boolean;
  /** 允许发送订单金额 */
  allowAmount: boolean;
};

export const DEFAULT_PRIVACY: AiPrivacy = { hideRecipient: true, cityOnly: true, allowProductName: true, allowAmount: false };

/** 发给模型前的一份运单资料（只含需要的字段）。 */
export type AiShipmentContext = {
  trackingNo?: string | null;
  carrier?: string | null;
  stage?: string | null;
  recipientName?: string | null;
  recipientPhone?: string | null;
  address?: string | null;
  city?: string | null;
  products?: string[];
  amount?: string | null;
  events?: { at: string; text: string; place?: string | null }[];
};

/**
 * 电话：中国大陆手机号（11 位，1[3-9] 开头）、日本手机号（0[789]0-xxxx-xxxx、+81…）、
 * 带分隔的北美或国际号码（(555) 010-0000、555-010-0000、+1-555-010-0000、+44 20 7946 0958 等）。
 * 前后不能紧挨字母数字——v2.55.0 起连续 10 / 12 位数字不再当电话（多半是单号，如 1234567890）。
 */
const PHONE_RE =
  /(?<![A-Za-z0-9])(?:\+81[\s-]?(?:0?[789]0|\d{1,4})[\s-]?\d{1,4}[\s-]?\d{4}|\+\d{1,3}[\s-](?:\d{1,4}[\s-]){1,3}\d{2,6}|\+\d{1,3}(?:1[3-9]\d{9}|0?[789]0\d{8})|(?:\+\d{1,3}[\s-]?)?(?:1[3-9]\d{9}|\(\d{3}\)[\s-]?\d{3}[\s-]?\d{4}|\d{3}[\s-]\d{3}[\s-]\d{4})|0[789]0[\s-]\d{4}[\s-]\d{4})(?![A-Za-z0-9])/g;
const EMAIL_RE = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** 自由文本里的电话、邮箱（隐藏收件人时）换成占位。 */
export function redactText(text: string, privacy: AiPrivacy): string {
  if (!privacy.hideRecipient) return text;
  return text.replace(EMAIL_RE, "[邮箱]").replace(PHONE_RE, "[电话]");
}

/** 按隐私设置去掉不该发出去的字段。 */
export function redactContext(ctx: AiShipmentContext, privacy: AiPrivacy): AiShipmentContext {
  const out: AiShipmentContext = { ...ctx };
  if (privacy.hideRecipient) {
    delete out.recipientName;
    delete out.recipientPhone;
  }
  if (privacy.cityOnly) delete out.address;
  if (!privacy.allowProductName) delete out.products;
  if (!privacy.allowAmount) delete out.amount;
  if (out.events) out.events = out.events.map((e) => ({ ...e, text: redactText(e.text, privacy) }));
  if (out.address) out.address = redactText(out.address, privacy);
  return out;
}

/** Key 只显示尾号：「••••7Q2c」。 */
export function keyTail(key: string | null | undefined): string | null {
  if (!key) return null;
  const k = key.trim();
  return k.length >= 8 ? `••••${k.slice(-4)}` : "••••";
}
