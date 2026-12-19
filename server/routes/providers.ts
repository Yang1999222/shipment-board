/**
 * 物流供应商设置: catalog, manual choice, credentials, 测试连接.
 *
 * Secrets are write-only: they are saved to data/provider-settings.json and
 * never returned. Every change is audited without the values.
 */
import { currentActor } from "../identity.ts";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { auditLogs } from "../db/schema.ts";
import type { AppDb } from "../db/client.ts";
import { findProvider } from "../../scripts/providers/catalog.mjs";
import { providerCatalog, testProvider } from "../../scripts/providers/index.mjs";
import {
  clearProviderCredentials,
  saveProviderCredentials,
  setActiveProvider,
} from "../../scripts/providers/settings.mjs";

const MAX_FIELD_LENGTH = 512;

type FieldDef = { key: string; label: string; type?: string; options?: { value: string }[] };

/**
 * Only known fields, only strings, bounded length, no control characters.
 * Returns an error message or the clean values.
 */
function cleanValues(
  fields: FieldDef[],
  raw: unknown,
): { ok: true; values: Record<string, string> } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, values: {} };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "values 必须是对象" };
  }
  const known = new Map(fields.map((f) => [f.key, f]));
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const field = known.get(k);
    if (!field) return { ok: false, message: `未知字段：${k}` };
    if (typeof v !== "string") return { ok: false, message: `「${field.label}」必须是文字` };
    const value = v.trim();
    if (value.length > MAX_FIELD_LENGTH) return { ok: false, message: `「${field.label}」太长` };
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(value)) return { ok: false, message: `「${field.label}」含有不可见字符` };
    if (value && field.type === "select" && !field.options?.some((o) => o.value === value)) {
      return { ok: false, message: `「${field.label}」不是可选的值` };
    }
    values[k] = value;
  }
  return { ok: true, values };
}

/**
 * Audit a settings change (field names only, never values). audit_logs.object_id
 * is a uuid column, so the provider id goes into the diff. The settings are
 * already written when this runs: an audit failure is logged, not returned.
 */
async function audit(db: AppDb, action: string, providerId: string, summary: string, diff: Record<string, unknown>) {
  try {
    await db.insert(auditLogs).values({
      actor: currentActor(),
      action,
      objectType: "provider",
      objectId: null,
      summary,
      diff: { provider: providerId, ...diff },
    });
  } catch (err) {
    console.error("[api] provider audit failed", err);
  }
}

function providerOr404(res: Parameters<Route["handle"]>[0]["res"], id: string) {
  const entry = findProvider(id);
  if (!entry) send(res, 404, { ok: false, message: `没有这个供应商：${id}` });
  return entry;
}

export const providerRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/track/providers/catalog",
    handle: async ({ res }) => {
      send(res, 200, { ok: true, ...providerCatalog() });
    },
  },
  {
    // Choose the provider every query uses; { provider: null } = back to .env rule.
    method: "PUT",
    pattern: "/api/track/providers/active",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const id = body.provider;
      if (id !== null && typeof id !== "string") {
        send(res, 400, { ok: false, message: "provider 必须是供应商编号或 null" });
        return;
      }
      if (id !== null && !findProvider(id)) {
        send(res, 404, { ok: false, message: `没有这个供应商：${id}` });
        return;
      }
      const entry = id === null ? null : findProvider(id);
      setActiveProvider(entry?.id ?? null);
      await audit(db, "provider.select", entry?.id ?? "-", entry ? `物流查询改用「${entry.name}」` : "物流查询改回 .env 规则", {
        active: entry?.id ?? null,
      });
      send(res, 200, { ok: true, ...providerCatalog() });
    },
  },
  {
    // Save fields: { values: { field: "..." }, clear?: ["field"] }. Empty values keep what is saved.
    method: "PUT",
    pattern: /^\/api\/track\/providers\/([^/]+)\/credentials$/,
    role: "admin",
    handle: async ({ req, res, db, match }) => {
      const entry = providerOr404(res, match[1]!);
      if (!entry) return;
      const body = (await readBody(req)) as Record<string, unknown>;
      const cleaned = cleanValues(entry.fields, body.values);
      if (!cleaned.ok) {
        send(res, 400, { ok: false, code: "invalid_values", message: cleaned.message });
        return;
      }
      const clear = Array.isArray(body.clear) ? body.clear : [];
      if (!clear.every((k) => typeof k === "string" && entry.fields.some((f: FieldDef) => f.key === k))) {
        send(res, 400, { ok: false, code: "invalid_values", message: "clear 里有未知字段" });
        return;
      }
      saveProviderCredentials(entry.id, cleaned.values, clear as string[]);
      const changed = Object.keys(cleaned.values).filter((k) => cleaned.values[k]);
      await audit(db, "provider.credentials", entry.id, `保存「${entry.name}」凭证`, {
        // Field names only, never values.
        set: changed,
        cleared: clear,
      });
      send(res, 200, { ok: true, ...providerCatalog() });
    },
  },
  {
    method: "DELETE",
    pattern: /^\/api\/track\/providers\/([^/]+)\/credentials$/,
    role: "admin",
    handle: async ({ res, db, match }) => {
      const entry = providerOr404(res, match[1]!);
      if (!entry) return;
      clearProviderCredentials(entry.id);
      await audit(db, "provider.credentials", entry.id, `清除「${entry.name}」在设置页保存的凭证`, {
        cleared: "all",
      });
      send(res, 200, { ok: true, ...providerCatalog() });
    },
  },
  {
    // 测试连接: { values?: unsaved fields, trackingNo?: real waybill to query }.
    method: "POST",
    pattern: /^\/api\/track\/providers\/([^/]+)\/test$/,
    role: "admin",
    handle: async ({ req, res, match }) => {
      const entry = providerOr404(res, match[1]!);
      if (!entry) return;
      const limited = checkRateLimit("provider_test");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      const cleaned = cleanValues(entry.fields, body.values);
      if (!cleaned.ok) {
        send(res, 400, { ok: false, code: "invalid_values", message: cleaned.message });
        return;
      }
      if (body.trackingNo !== undefined && typeof body.trackingNo !== "string") {
        send(res, 400, { ok: false, message: "trackingNo 必须是文字" });
        return;
      }
      const trackingNo = String(body.trackingNo || "").trim().replace(/\s+/g, "").slice(0, 64);
      const result = await testProvider(entry.id, cleaned.values, trackingNo);
      send(res, 200, { ...result, provider: entry.id });
    },
  },
];
