/**
 * v2.53.0 设置 · AI 模型：服务商 Key、按功能选模型、隐私脱敏、月度预算。
 *
 * 存在数据目录的 ai-settings.json（和 app-settings.json 同一个文件夹；AI_SETTINGS_PATH 可改），
 * 原子写入、权限 0600，不进数据库，所以备份和导出里没有 Key。
 * Key 用 secretBox.ts 加密（钥匙是 data/secret.key，和邮箱授权码同一把），只写不读：
 * 接口只回「填没填」和尾号四位。没在页面填 Claude Key 时，用 .env 的 ANTHROPIC_API_KEY。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { appSettingsPath } from "../appSettings.ts";
import { isSealedBox, open, seal, secretKeyPath, type SealedBox } from "../secretBox.ts";
import {
  AI_FEATURES,
  AI_REGIONS,
  CUSTOM_PROVIDER_MAX,
  PRESET_IDS,
  PRESET_PROVIDERS,
  isCustomProvider,
  isPresetProvider,
  type AiRegion,
  type CustomProviderId,
  type PresetProviderId,
  DEFAULT_PRIVACY,
  defaultModelFor,
  keyTail,
  parseModelRef,
  type AiFeatureId,
  type AiPrivacy,
  type CompatProviderId,
  type CustomModel,
  type ProviderAvailability,
  anyReady,
} from "../../../src/lib/aiCatalog.ts";

type ProviderCheck = { verifiedAt: string | null; lastError: string | null };

export type CompatStored = ProviderCheck & { baseUrl: string | null; key: SealedBox | null; models: CustomModel[] };
/** v2.59.0「＋ 添加提供方」：名字、地址、数据发往 */
export type CustomStored = CompatStored & { id: CustomProviderId; name: string; region: AiRegion };

export type StoredAi = {
  anthropic: ProviderCheck & { key: SealedBox | null };
  openai: CompatStored;
  ollama: ProviderCheck & { baseUrl: string | null; models: CustomModel[] };
  custom: CustomStored[];
  routes: Partial<Record<AiFeatureId, { model: string | null; fallback: string | null }>>;
  privacy: AiPrivacy;
  /** monthlyCny = 0：不设上限 */
  budget: { monthlyCny: number; warnAt: number };
  /** v3 P5 自动写的小结，每日、每周分别开关 */
  summary: { daily: boolean; weekly: boolean };
  updatedAt: string | null;
} & Record<PresetProviderId, CompatStored>;

export const DEFAULT_BUDGET_CNY = 100;
export const DEFAULT_OLLAMA_URL = "http://localhost:11434";

export function aiSettingsPath() {
  const fromEnv = String(process.env.AI_SETTINGS_PATH || "").trim();
  return resolve(fromEnv || resolve(dirname(appSettingsPath()), "ai-settings.json"));
}

export const aiKeyPath = () => secretKeyPath(appSettingsPath());

function check(): ProviderCheck {
  return { verifiedAt: null, lastError: null };
}

function presetModels(id: PresetProviderId): CustomModel[] {
  return PRESET_PROVIDERS[id].models.map((name) => ({ name, tools: true, inCny: 0, outCny: 0 }));
}

function empty(): StoredAi {
  const presets = Object.fromEntries(PRESET_IDS.map((id) => [id, { ...check(), baseUrl: null, key: null, models: presetModels(id) }])) as Record<PresetProviderId, CompatStored>;
  return {
    ...presets,
    anthropic: { ...check(), key: null },
    openai: { ...check(), baseUrl: null, key: null, models: [] },
    ollama: { ...check(), baseUrl: null, models: [] },
    custom: [],
    routes: {},
    privacy: { ...DEFAULT_PRIVACY },
    budget: { monthlyCny: DEFAULT_BUDGET_CNY, warnAt: 0.8 },
    summary: { daily: true, weekly: true },
    updatedAt: null,
  };
}

function str(v: unknown, max = 300): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

function num(v: unknown, min: number, max: number): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

export function cleanModels(raw: unknown): CustomModel[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomModel[] = [];
  for (const m of raw.slice(0, 20)) {
    const r = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
    const name = str(r.name, 120);
    // eslint-disable-next-line no-control-regex
    if (!name || /[\u0000-\u001f\u007f]/.test(name) || out.some((x) => x.name === name)) continue;
    out.push({
      name,
      tools: r.tools === true,
      inCny: num(r.inCny, 0, 10_000) ?? 0,
      outCny: num(r.outCny, 0, 10_000) ?? 0,
    });
  }
  return out;
}

function checks(r: Record<string, unknown>): ProviderCheck {
  return { verifiedAt: str(r.verifiedAt, 40), lastError: str(r.lastError, 300) };
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function cleanPrivacy(raw: unknown, base: AiPrivacy = DEFAULT_PRIVACY): AiPrivacy {
  const r = obj(raw);
  const pick = (k: keyof AiPrivacy) => (typeof r[k] === "boolean" ? (r[k] as boolean) : base[k]);
  return { hideRecipient: pick("hideRecipient"), cityOnly: pick("cityOnly"), allowProductName: pick("allowProductName"), allowAmount: pick("allowAmount") };
}

export function cleanSummary(raw: unknown, base: StoredAi["summary"]): StoredAi["summary"] {
  const r = obj(raw);
  return { daily: typeof r.daily === "boolean" ? r.daily : base.daily, weekly: typeof r.weekly === "boolean" ? r.weekly : base.weekly };
}

function sanitize(raw: unknown): StoredAi {
  const out = empty();
  const r = obj(raw);
  const a = obj(r.anthropic);
  out.anthropic = { ...checks(a), key: isSealedBox(a.key) ? a.key : null };
  for (const id of PRESET_IDS) {
    const d = obj(r[id]);
    out[id] = {
      ...checks(d),
      baseUrl: str(d.baseUrl),
      key: isSealedBox(d.key) ? d.key : null,
      models: Array.isArray(d.models) ? cleanModels(d.models) : out[id].models,
    };
  }
  const o = obj(r.openai);
  out.openai = { ...checks(o), baseUrl: str(o.baseUrl), key: isSealedBox(o.key) ? o.key : null, models: cleanModels(o.models) };
  const l = obj(r.ollama);
  out.ollama = { ...checks(l), baseUrl: str(l.baseUrl), models: cleanModels(l.models) };
  if (Array.isArray(r.custom)) {
    for (const raw of r.custom.slice(0, CUSTOM_PROVIDER_MAX)) {
      const c = obj(raw);
      const id = str(c.id, 40);
      const name = str(c.name, 40);
      if (!id || !isCustomProvider(id) || !name || out.custom.some((x) => x.id === id)) continue;
      out.custom.push({
        ...checks(c),
        id,
        name,
        region: AI_REGIONS.includes(c.region as AiRegion) ? (c.region as AiRegion) : "unknown",
        baseUrl: str(c.baseUrl),
        key: isSealedBox(c.key) ? c.key : null,
        models: cleanModels(c.models),
      });
    }
  }
  const routes = obj(r.routes);
  for (const f of AI_FEATURES) {
    const x = obj(routes[f.id]);
    const model = str(x.model, 200);
    const fallback = str(x.fallback, 200);
    if (model || fallback) {
      out.routes[f.id] = {
        model: model && parseModelRef(model) ? model : null,
        fallback: fallback && parseModelRef(fallback) ? fallback : null,
      };
    }
  }
  out.privacy = cleanPrivacy(r.privacy);
  const b = obj(r.budget);
  out.budget = { monthlyCny: num(b.monthlyCny, 0, 1_000_000) ?? DEFAULT_BUDGET_CNY, warnAt: num(b.warnAt, 0.1, 1) ?? 0.8 };
  out.summary = cleanSummary(r.summary, out.summary);
  out.updatedAt = str(r.updatedAt, 40);
  return out;
}

let cache: { path: string; mtimeMs: number; value: StoredAi } = { path: "", mtimeMs: -1, value: empty() };

export function readAiSettings(): StoredAi {
  const path = aiSettingsPath();
  if (!existsSync(path)) {
    cache = { path, mtimeMs: -1, value: empty() };
    return cache.value;
  }
  const mtimeMs = statSync(path).mtimeMs;
  if (cache.path === path && cache.mtimeMs === mtimeMs) return cache.value;
  let value = empty();
  try {
    value = sanitize(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    value = empty();
  }
  cache = { path, mtimeMs, value };
  return value;
}

export function writeAiSettings(next: StoredAi): StoredAi {
  const path = aiSettingsPath();
  mkdirSync(dirname(path), { recursive: true });
  const body = JSON.stringify({ ...next, updatedAt: new Date().toISOString() }, null, 2);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  renameSync(tmp, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    /* Windows */
  }
  cache = { path: "", mtimeMs: -1, value: empty() };
  return readAiSettings();
}

export function updateAiSettings(fn: (cur: StoredAi) => StoredAi): StoredAi {
  return writeAiSettings(fn(readAiSettings()));
}

export function sealKey(plain: string): SealedBox {
  return seal(plain, aiKeyPath());
}

/** v2.59.0 兼容接口那一行（预设 / 旧兼容接口 / 自己加的）；自己加的没有就是 null。 */
export function compatRow(s: StoredAi, id: CompatProviderId): CompatStored | CustomStored | null {
  if (isCustomProvider(id)) return s.custom.find((c) => c.id === id) ?? null;
  return s[id];
}

/** 把一行兼容接口写回去（自己加的按 id 换） */
export function withCompatRow(s: StoredAi, id: CompatProviderId, row: CompatStored): StoredAi {
  if (isCustomProvider(id)) return { ...s, custom: s.custom.map((c) => (c.id === id ? { ...c, ...row } : c)) };
  return { ...s, [id]: row };
}

/** 所有兼容接口：预设、旧的兼容接口、自己加的（页面卡片和可选模型都按这个顺序） */
export function compatIds(s: StoredAi): CompatProviderId[] {
  return [...PRESET_IDS, "openai", ...s.custom.map((c) => c.id)];
}

/** 兼容接口的名字 */
export function compatName(s: StoredAi, id: CompatProviderId): string {
  if (isCustomProvider(id)) return s.custom.find((c) => c.id === id)?.name ?? id;
  if (isPresetProvider(id)) return PRESET_PROVIDERS[id].name;
  return "OpenAI 兼容接口";
}

/** 每家的模型（算费用用） */
export function allCustomModels(s: StoredAi): Record<string, CustomModel[]> {
  const out: Record<string, CustomModel[]> = { ollama: s.ollama.models };
  for (const id of compatIds(s)) out[id] = compatRow(s, id)?.models ?? [];
  return out;
}

/** 解开的 Key（只在服务端用）；source 说明来自哪里。 */
export function providerKey(id: "anthropic" | CompatProviderId): { key: string | null; source: "settings" | "env" | null; unreadable: boolean } {
  const s = readAiSettings();
  const box = id === "anthropic" ? s.anthropic.key : (compatRow(s, id)?.key ?? null);
  if (box) {
    const key = open(box, aiKeyPath());
    if (key) return { key, source: "settings", unreadable: false };
    return { key: null, source: null, unreadable: true };
  }
  if (id === "anthropic") {
    const env = String(process.env.ANTHROPIC_API_KEY || "").trim();
    if (env) return { key: env, source: "env", unreadable: false };
  }
  return { key: null, source: null, unreadable: false };
}

/** 兼容接口地址：DeepSeek / Gemini 没填就用官方地址。 */
export function compatBaseUrl(id: CompatProviderId, s: StoredAi = readAiSettings()): string | null {
  const url = compatRow(s, id)?.baseUrl || (isPresetProvider(id) ? PRESET_PROVIDERS[id].baseUrl : null);
  return url ? url.replace(/\/+$/, "") : null;
}

export function ollamaUrl(s: StoredAi = readAiSettings()) {
  return (s.ollama.baseUrl || DEFAULT_OLLAMA_URL).replace(/\/+$/, "");
}

/** 哪些服务商配好了（有 Key / 地址 + 至少一个模型）。 */
export function availability(s: StoredAi = readAiSettings()): ProviderAvailability {
  return {
    anthropic: Boolean(providerKey("anthropic").key),
    compat: compatIds(s).map((id) => {
      const row = compatRow(s, id)!;
      return { id, name: compatName(s, id), ready: Boolean(compatBaseUrl(id, s) && providerKey(id).key && row.models.length), models: row.models };
    }),
    // 本地模型不需要 Key：填了模型名就算配好（连不连得上看「测试连接」）
    ollama: { ready: s.ollama.models.length > 0, models: s.ollama.models },
  };
}

/** 某项功能现在用哪个模型、备用哪个（没选过就按默认）。 */
export function routeFor(feature: AiFeatureId, s: StoredAi = readAiSettings()): { model: string | null; fallback: string | null } {
  const av = availability(s);
  const r = s.routes[feature];
  return { model: r?.model ?? defaultModelFor(av, feature), fallback: r?.fallback ?? null };
}

export function anyProviderReady(s: StoredAi = readAiSettings()) {
  return anyReady(availability(s));
}

/** 给页面看的服务商情况（不含 Key 本身）。 */
export function providersPublic(s: StoredAi = readAiSettings()) {
  const a = providerKey("anthropic");
  const o = providerKey("openai");

  const tail = (id: "anthropic" | CompatProviderId) => {
    const k = providerKey(id).key;
    return keyTail(k);
  };
  const row = (id: "anthropic" | "openai" | "ollama") => s[id];
  const presetPublic = (id: PresetProviderId) => {
    const k = providerKey(id);
    return {
      configured: Boolean(k.key),
      unreadable: k.unreadable,
      baseUrl: compatBaseUrl(id, s),
      keyTail: tail(id),
      models: s[id].models,
      verifiedAt: s[id].verifiedAt,
      lastError: s[id].lastError,
    };
  };
  return {
    anthropic: {
      configured: Boolean(a.key),
      source: a.source,
      unreadable: a.unreadable,
      keyTail: tail("anthropic"),
      verifiedAt: row("anthropic").verifiedAt,
      lastError: row("anthropic").lastError,
    },
    ...(Object.fromEntries(PRESET_IDS.map((id) => [id, presetPublic(id)])) as Record<PresetProviderId, ReturnType<typeof presetPublic>>),
    openai: {
      configured: Boolean(s.openai.baseUrl && o.key),
      unreadable: o.unreadable,
      baseUrl: s.openai.baseUrl,
      keyTail: tail("openai"),
      models: s.openai.models,
      verifiedAt: row("openai").verifiedAt,
      lastError: row("openai").lastError,
    },
    ollama: {
      configured: s.ollama.models.length > 0,
      baseUrl: ollamaUrl(s),
      models: s.ollama.models,
      verifiedAt: row("ollama").verifiedAt,
      lastError: row("ollama").lastError,
    },
    // v2.59.0 自己加的提供方
    custom: s.custom.map((c) => {
      const k = providerKey(c.id);
      return {
        id: c.id,
        name: c.name,
        region: c.region,
        configured: Boolean(c.baseUrl && k.key),
        unreadable: k.unreadable,
        baseUrl: c.baseUrl,
        keyTail: keyTail(k.key),
        models: c.models,
        verifiedAt: c.verifiedAt,
        lastError: c.lastError,
      };
    }),
  };
}
