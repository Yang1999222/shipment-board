import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findProvider } from "../scripts/providers/catalog.mjs";
import {
  credentialsFor,
  providerCatalog,
  queryWithActiveProvider,
  resolveProvider,
  testProvider,
} from "../scripts/providers/index.mjs";
import {
  clearProviderCredentials,
  readProviderSettings,
  saveProviderCredentials,
  setActiveProvider,
} from "../scripts/providers/settings.mjs";

let dir = "";
const ENV_KEYS = ["TRACK_PROVIDER", "TRACKINGMORE_API_KEY", "AFTERSHIP_API_KEY", "KUAIDI100_CUSTOMER", "KUAIDI100_KEY", "SF_PARTNER_ID"];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "prov-settings-"));
  process.env.PROVIDER_SETTINGS_PATH = join(dir, "provider-settings.json");
  for (const k of ENV_KEYS) delete process.env[k];
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
  for (const k of ENV_KEYS) delete process.env[k];
});

describe("settings store", () => {
  it("no file → nothing set; saves with 0600, merges fields, clears", () => {
    expect(readProviderSettings()).toMatchObject({ active: null, credentials: {} });
    saveProviderCredentials("kuaidi100", { customer: "C1", key: "K1" });
    saveProviderCredentials("kuaidi100", { key: "", phone: "1380000" });
    expect(readProviderSettings().credentials.kuaidi100).toEqual({ customer: "C1", key: "K1", phone: "1380000" });
    if (process.platform !== "win32") {
      expect(statSync(process.env.PROVIDER_SETTINGS_PATH!).mode & 0o777).toBe(0o600);
    }
    saveProviderCredentials("kuaidi100", {}, ["phone"]);
    expect(readProviderSettings().credentials.kuaidi100).toEqual({ customer: "C1", key: "K1" });
    clearProviderCredentials("kuaidi100");
    expect(readProviderSettings().credentials.kuaidi100).toBeUndefined();
  });

  it("a damaged file is treated as empty, not a crash", () => {
    writeFileSync(process.env.PROVIDER_SETTINGS_PATH!, "{not json");
    expect(readProviderSettings()).toMatchObject({ active: null, credentials: {} });
    expect(resolveProvider().provider.id).toBe("mock");
  });

  it("settings-page value beats .env; empty page field falls back to .env", () => {
    process.env.KUAIDI100_CUSTOMER = "env-customer";
    process.env.KUAIDI100_KEY = "env-key";
    saveProviderCredentials("kuaidi100", { key: "page-key" });
    const creds = credentialsFor(findProvider("kuaidi100")!);
    expect(creds).toMatchObject({ customer: "env-customer", key: "page-key" });
  });
});

describe("manual choice wins", () => {
  it("chosen provider is used even when another has keys; missing keys → error, not mock", async () => {
    process.env.TRACKINGMORE_API_KEY = "tm";
    setActiveProvider("aftership");
    const r = resolveProvider();
    expect(r.provider.id).toBe("aftership");
    expect(r.manual).toBe(true);
    expect(r.missing).toEqual(["API Key"]);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const q = await queryWithActiveProvider("1Z1");
    expect(q.ok).toBe(false);
    expect(q.errorClass).toBe("auth");
    expect(q.message).toMatch(/未配置密钥/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("with keys saved, queries go to the chosen provider with its creds", async () => {
    saveProviderCredentials("aftership", { apiKey: "as-123" });
    setActiveProvider("aftership");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ meta: { code: 200 }, data: { trackings: [{ tracking_number: "1Z1", checkpoints: [{ checkpoint_time: "t", message: "ok" }] }] } })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const q = await queryWithActiveProvider("1Z1");
    expect(q.ok).toBe(true);
    expect(q.provider).toBe("aftership");
    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ "as-api-key": "as-123" });
  });

  it("choosing null goes back to the .env rule", () => {
    process.env.TRACKINGMORE_API_KEY = "tm";
    setActiveProvider("mock");
    expect(resolveProvider().provider.id).toBe("mock");
    setActiveProvider(null);
    expect(resolveProvider().reason).toBe("auto_trackingmore");
  });

  it("auto also uses keys saved on the settings page", () => {
    saveProviderCredentials("aftership", { apiKey: "k" });
    expect(resolveProvider().reason).toBe("auto_aftership");
  });
});

describe("catalog never exposes secrets", () => {
  it("secret fields have no value; plain fields show theirs; source is reported", () => {
    process.env.KUAIDI100_CUSTOMER = "cust-from-env";
    saveProviderCredentials("kuaidi100", { key: "TOP-SECRET-KEY" });
    saveProviderCredentials("sfexpress", { partnerId: "P9", checkWord: "CHECKWORD-SECRET" });
    const c = providerCatalog();
    const text = JSON.stringify(c);
    expect(text).not.toContain("TOP-SECRET-KEY");
    expect(text).not.toContain("CHECKWORD-SECRET");
    const k100 = c.providers.find((p) => p.id === "kuaidi100")!;
    expect(k100.fields.find((f) => f.key === "key")).toMatchObject({ configured: true, source: "settings", value: undefined });
    expect(k100.fields.find((f) => f.key === "customer")).toMatchObject({ source: "env", value: "cust-from-env" });
    expect(k100.configured).toBe(true);
    expect(c.categories.map((x) => x.id)).toEqual(["international", "domestic", "carrier", "demo"]);
    // v2.66.5 The settings file holds them encrypted; only the server can open them.
    const onDisk = readFileSync(process.env.PROVIDER_SETTINGS_PATH!, "utf8");
    expect(onDisk).not.toContain("TOP-SECRET-KEY");
    expect(onDisk).not.toContain("CHECKWORD-SECRET");
    expect(readProviderSettings().credentials.kuaidi100?.key).toBe("TOP-SECRET-KEY");
  });

  it("v2.66.5: plain values from an older version keep working and are rewritten encrypted", () => {
    const file = process.env.PROVIDER_SETTINGS_PATH!;
    writeFileSync(
      file,
      JSON.stringify({ active: "trackingmore", credentials: { trackingmore: { apiKey: "OLD-PLAIN-KEY" } }, updatedAt: "2026-12-01T00:00:00.000Z" }),
    );
    expect(readProviderSettings()).toMatchObject({ active: "trackingmore", credentials: { trackingmore: { apiKey: "OLD-PLAIN-KEY" } } });
    const after = readFileSync(file, "utf8");
    expect(after).not.toContain("OLD-PLAIN-KEY");
    expect(JSON.parse(after).updatedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(existsSync(join(dir, "secret.key"))).toBe(true);
    expect(credentialsFor(findProvider("trackingmore")!).apiKey).toBe("OLD-PLAIN-KEY");
  });

  it("v2.66.5: a value that cannot be opened (secret.key lost) counts as not set", () => {
    saveProviderCredentials("aftership", { apiKey: "KEY-1" });
    rmSync(join(dir, "secret.key"));
    // Force a re-read: the cache is keyed by mtime.
    const file = process.env.PROVIDER_SETTINGS_PATH!;
    const later = new Date(Date.now() + 5_000);
    utimesSync(file, later, later);
    expect(readProviderSettings().credentials.aftership).toBeUndefined();
  });
});

describe("测试连接", () => {
  it("missing fields → says which", async () => {
    const r = await testProvider("kdniao", {});
    expect(r).toMatchObject({ ok: false, verdict: "missing" });
    expect(r.message).toMatch(/EBusinessID/);
  });

  it("uses the key-only check (no query) and typed values before saved ones", async () => {
    saveProviderCredentials("trackingmore", { apiKey: "saved" });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ meta: { code: 200 }, data: [] })));
    vi.stubGlobal("fetch", fetchMock);
    const r = await testProvider("trackingmore", { apiKey: "typed" });
    expect(r).toMatchObject({ ok: true, verdict: "key_ok" });
    expect(String(fetchMock.mock.calls[0]![0])).toContain("/couriers/all");
    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ "Tracking-Api-Key": "typed" });
  });

  it("bad key → auth verdict", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ meta: { code: 401, message: "Invalid API key" } }), { status: 401 })));
    const r = await testProvider("aftership", { apiKey: "bad" });
    expect(r).toMatchObject({ ok: false, verdict: "auth" });
    expect(r.message).toMatch(/凭证无效/);
  });

  it("no ping (快递100): sample query; not-found sample still means the key works", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response("[]"))
        .mockResolvedValueOnce(new Response(JSON.stringify({ result: false, returnCode: "500", message: "查询无结果，请隔段时间再查" }))),
    );
    const r = await testProvider("kuaidi100", { customer: "c", key: "k" });
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/密钥有效/);
  });

  it("unknown provider", async () => {
    expect((await testProvider("nope")).verdict).toBe("unknown_provider");
  });
});
