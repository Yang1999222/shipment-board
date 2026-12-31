/**
 * One entry point for logistics tracking, whatever provider is behind it.
 *
 * Which provider answers a query:
 *   1. The one chosen on the settings page (data/provider-settings.json).
 *      Manual choice wins: if its keys are missing the query fails with
 *      「未配置密钥」 instead of quietly switching to another provider or to
 *      fake data.
 *   2. Nothing chosen there → the .env rule as before:
 *      TRACK_PROVIDER=<id> forces one (missing key → mock with a warning);
 *      TRACK_PROVIDER=auto (default) takes the first provider with keys in
 *      AUTO_ORDER, else mock.
 *
 * Credentials: a field saved on the settings page wins over its .env
 * variable. Secret values never leave this module except toward the provider.
 */
import { ENV_17_KEY, PROVIDERS, PROVIDER_CATEGORIES, findProvider } from "./catalog.mjs";
import { classifyProviderError, labelledMessage, withProviderErrorClass } from "./errors.mjs";
import { mockProvider } from "./mock.mjs";
import { readProviderSettings } from "./settings.mjs";

/** auto: first provider with keys wins. 顺丰直连 only reads SF waybills, so it is never auto. */
const AUTO_ORDER = ["trackingmore", "17track", "ship24", "aftership", "kuaidi100", "kdniao"];

/** Field values for a provider: overrides → settings page → .env. */
export function credentialsFor(entry, overrides = {}, settings = readProviderSettings()) {
  const saved = settings.credentials?.[entry.id] || {};
  const out = {};
  for (const f of entry.fields) {
    const typed = typeof overrides[f.key] === "string" ? overrides[f.key].trim() : "";
    const value = typed || saved[f.key] || String(process.env[f.env] || "").trim();
    if (value) out[f.key] = value;
  }
  return out;
}

export function missingFields(entry, creds) {
  return entry.fields.filter((f) => f.required && !creds[f.key]).map((f) => f.label);
}

function isConfigured(entry, settings) {
  return missingFields(entry, credentialsFor(entry, {}, settings)).length === 0;
}

export function resolveProvider() {
  const settings = readProviderSettings();

  const manual = settings.active ? findProvider(settings.active) : null;
  if (manual) {
    const creds = credentialsFor(manual, {}, settings);
    const missing = missingFields(manual, creds);
    return {
      provider: manual.adapter,
      entry: manual,
      creds,
      reason: missing.length ? `manual_${manual.id}_missing_key` : `manual_${manual.id}`,
      hasCredentials: manual.fields.length > 0 && missing.length === 0,
      manual: true,
      missing,
      warning: missing.length ? `已选择「${manual.name}」，但还没填：${missing.join("、")}` : undefined,
    };
  }

  const mode = String(process.env.TRACK_PROVIDER || "auto").toLowerCase();
  const mock = findProvider("mock");
  const mockResult = (reason, warning) => ({
    provider: mockProvider,
    entry: mock,
    creds: {},
    reason,
    hasCredentials: false,
    manual: false,
    missing: [],
    warning,
  });

  if (mode === "mock") return mockResult("forced_mock");

  if (mode !== "auto") {
    const forced = findProvider(mode);
    if (forced && forced.id !== "mock") {
      const creds = credentialsFor(forced, {}, settings);
      const missing = missingFields(forced, creds);
      if (missing.length) {
        return mockResult(
          `${forced.id}_missing_key_fallback_mock`,
          `TRACK_PROVIDER=${forced.id} 但未配置 ${missing.join("、")}，已回退 mock`,
        );
      }
      return {
        provider: forced.adapter,
        entry: forced,
        creds,
        reason: `forced_${forced.id}`,
        hasCredentials: true,
        manual: false,
        missing: [],
      };
    }
  }

  for (const id of AUTO_ORDER) {
    const entry = findProvider(id);
    if (entry && isConfigured(entry, settings)) {
      return {
        provider: entry.adapter,
        entry,
        creds: credentialsFor(entry, {}, settings),
        reason: `auto_${id}`,
        hasCredentials: true,
        manual: false,
        missing: [],
      };
    }
  }
  return mockResult("auto_mock");
}

function fieldStatus(entry, settings) {
  const saved = settings.credentials?.[entry.id] || {};
  return entry.fields.map((f) => {
    const fromPage = Boolean(saved[f.key]);
    const fromEnv = !fromPage && Boolean(String(process.env[f.env] || "").trim());
    return {
      key: f.key,
      label: f.label,
      env: f.env,
      secret: f.secret,
      required: f.required,
      type: f.type || "text",
      options: f.options,
      placeholder: f.placeholder,
      help: f.help,
      configured: fromPage || fromEnv,
      source: fromPage ? "settings" : fromEnv ? "env" : null,
      // Non-secret values may be shown so the user sees what is set.
      value: !f.secret && (fromPage || fromEnv) ? saved[f.key] || String(process.env[f.env]).trim() : undefined,
    };
  });
}

/** Everything the settings page needs. Never contains secret values. */
export function providerCatalog() {
  const settings = readProviderSettings();
  const resolved = resolveProvider();
  return {
    active: resolved.entry?.id || resolved.provider.id,
    manual: resolved.manual,
    selected: settings.active,
    categories: PROVIDER_CATEGORIES,
    providers: PROVIDERS.map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      blurb: p.blurb,
      website: p.website,
      docs: p.docs,
      keyHelp: p.keyHelp,
      pricing: p.pricing,
      fields: fieldStatus(p, settings),
      configured: p.fields.length === 0 || isConfigured(p, settings),
      canPing: Boolean(p.ping),
    })),
  };
}

export function publicProviderStatus() {
  const resolved = resolveProvider();
  return {
    activeProvider: resolved.provider.id,
    activeProviderName: resolved.entry?.name || resolved.provider.name,
    reason: resolved.reason,
    hasCredentials: resolved.hasCredentials,
    manual: resolved.manual,
    warning: resolved.warning,
    /** Presence only; never the values. */
    configuredEnv: {
      TRACK_PROVIDER: process.env.TRACK_PROVIDER || "auto",
      [ENV_17_KEY]: { present: Boolean(process.env[ENV_17_KEY]) },
      TRACKINGMORE_API_KEY: { present: Boolean(process.env.TRACKINGMORE_API_KEY) },
      SHIP24_API_KEY: { present: Boolean(process.env.SHIP24_API_KEY) },
      AFTERSHIP_API_KEY: { present: Boolean(process.env.AFTERSHIP_API_KEY) },
      KUAIDI100_CUSTOMER: { present: Boolean(process.env.KUAIDI100_CUSTOMER) },
      KUAIDI100_KEY: { present: Boolean(process.env.KUAIDI100_KEY) },
      KDNIAO_API_KEY: { present: Boolean(process.env.KDNIAO_API_KEY) },
      SF_CHECK_WORD: { present: Boolean(process.env.SF_CHECK_WORD) },
    },
    supportedProviders: PROVIDERS.map((p) => ({ id: p.id, name: p.name, needsKey: p.fields.some((f) => f.required) })),
    pollIntervalMinutes: Number(process.env.TRACK_POLL_MINUTES || 0) || null,
    note: "凭证只存在服务端（设置页或 .env），不会返回明文。真实供应商需另行确认承运商覆盖与费用。",
  };
}

const PROVIDER_LABEL_RE = /^(TrackingMore|17TRACK|Ship24|Kuaidi100|AfterShip|Kdniao|SF)\s+(\d{3})/i;

/** 17TRACK 没有自己的「手机号后四位」：用别的供应商那一栏里存过的。没存、不是四位数字的是空的。 */
function savedPhoneTail() {
  const settings = readProviderSettings();
  for (const id of ["trackingmore", "kdniao", "sfexpress", "kuaidi100"]) {
    const saved = credentialsFor(findProvider(id), {}, settings);
    const digits = String(saved.phoneTail || saved.phone || "").replace(/\D/g, "");
    if (digits.length >= 4) return digits.slice(-4);
  }
  return "";
}

async function runQuery(entry, creds, trackingNo, carrierHint, meta) {
  try {
    const own = entry.id === "17track" ? { ...creds, phoneTail: savedPhoneTail() } : creds;
    const result = await entry.adapter.query(trackingNo, carrierHint, creds.apiKey, own);
    return withProviderErrorClass(
      { ...result, provider: result.provider || entry.id, providerMeta: meta },
      { provider: entry.id },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const m = PROVIDER_LABEL_RE.exec(message);
    return withProviderErrorClass(
      {
        ok: false,
        events: [],
        carrier: carrierHint || undefined,
        message,
        provider: entry.id,
        providerMeta: meta,
      },
      { status: m ? Number(m[2]) : undefined, provider: entry.id },
    );
  }
}

export async function queryWithActiveProvider(trackingNo, carrierHint) {
  const resolved = resolveProvider();
  const meta = { id: resolved.provider.id, reason: resolved.reason, warning: resolved.warning };
  if (resolved.manual && resolved.missing.length) {
    return withProviderErrorClass(
      {
        ok: false,
        events: [],
        carrier: carrierHint || undefined,
        message: `未配置密钥：${resolved.warning}。请到「录入与运维 → 物流供应商」填写。`,
        provider: resolved.provider.id,
        providerMeta: meta,
      },
      { status: 401, provider: resolved.provider.id },
    );
  }
  const entry = resolved.entry || findProvider(resolved.provider.id) || findProvider("mock");
  return runQuery(entry, resolved.creds || {}, trackingNo, carrierHint, meta);
}

/**
 * 「测试连接」: check one provider's keys (typed-but-unsaved values first,
 * then saved / .env). Uses the provider's key-only check when it has one, so
 * no query quota is spent; otherwise, or when a waybill is given, runs one
 * real query. Never writes to the ledger.
 */
export async function testProvider(providerId, overrides = {}, trackingNo = "") {
  const entry = findProvider(providerId);
  if (!entry) return { ok: false, verdict: "unknown_provider", message: "没有这个供应商" };
  const creds = credentialsFor(entry, overrides);
  const missing = missingFields(entry, creds);
  if (missing.length) {
    return { ok: false, verdict: "missing", message: `还没填：${missing.join("、")}` };
  }
  const started = Date.now();
  const no = String(trackingNo || "").trim();

  if (!no && entry.ping) {
    try {
      const r = await entry.ping(creds);
      return { ok: true, verdict: "key_ok", message: r.message, ms: Date.now() - started };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const m = PROVIDER_LABEL_RE.exec(message);
      const errorClass = err?.errorClass || classifyProviderError({ ok: false, message, status: m ? Number(m[2]) : undefined });
      return {
        ok: false,
        verdict: errorClass || "unknown",
        errorClass,
        message: labelledMessage(errorClass, message),
        ms: Date.now() - started,
      };
    }
  }

  const sample = no || "SF1234567890123";
  const result = await runQuery(entry, creds, sample, undefined, { id: entry.id, reason: "test" });
  // Reaching the provider with a valid key but an unknown sample number is a pass.
  // (A waybill the user typed that is "invalid" may never have reached the
  // provider, e.g. a non-SF number on 顺丰直连, so it proves nothing.)
  const passClasses = no ? ["not_found", "empty"] : ["not_found", "invalid", "empty"];
  const keyWorks = result.ok || passClasses.includes(String(result.errorClass || ""));
  return {
    ok: keyWorks,
    verdict: result.ok ? "query_ok" : keyWorks ? "key_ok" : result.errorClass || "unknown",
    errorClass: result.errorClass,
    message: result.ok
      ? `查询成功：${result.events?.length || 0} 条轨迹。`
      : keyWorks
        ? no
          ? `密钥有效。${labelledMessage(result.errorClass, result.message)}`
          : "密钥有效（用示例单号测试，查不到这单是正常的）。"
        : labelledMessage(result.errorClass, result.message),
    events: no ? (result.events || []).slice(0, 5) : undefined,
    ms: Date.now() - started,
  };
}

export { classifyProviderError, withProviderErrorClass };
