/**
 * 物流供应商设置 API (server/routes/providers.ts). Secret values are only ever
 * sent to the server, never read back: a saved secret shows as configured.
 */
import { boardFetch } from "./boardFetch.ts";

export type ProviderField = {
  key: string;
  label: string;
  env: string;
  secret: boolean;
  required: boolean;
  type: "text" | "select";
  options?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
  configured: boolean;
  source: "settings" | "env" | null;
  /** Current value, for non-secret fields only. */
  value?: string;
};

export type ProviderInfo = {
  id: string;
  name: string;
  category: string;
  blurb: string;
  website: string;
  docs: string;
  keyHelp: string;
  pricing: string;
  fields: ProviderField[];
  configured: boolean;
  canPing: boolean;
};

export type ProviderCatalog = {
  active: string;
  manual: boolean;
  selected: string | null;
  categories: { id: string; name: string; blurb: string }[];
  providers: ProviderInfo[];
};

export type ProviderTestResult = {
  ok: boolean;
  verdict: string;
  errorClass?: string;
  message: string;
  events?: { time: string; description: string; location?: string }[];
  ms?: number;
};

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await boardFetch(path, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  let data: (T & { ok?: boolean; message?: string }) | null = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok || !data) {
    throw new Error(data?.message || `请求失败（HTTP ${res.status}）`);
  }
  return data;
}

export function fetchProviderCatalog() {
  return call<ProviderCatalog>("/api/track/providers/catalog");
}

/** null = stop choosing manually and go back to the .env rule. */
export function selectProvider(providerId: string | null) {
  return call<ProviderCatalog>("/api/track/providers/active", {
    method: "PUT",
    body: JSON.stringify({ provider: providerId }),
  });
}

/** Empty values keep what is saved; `clear` removes fields. */
export function saveProviderFields(
  providerId: string,
  values: Record<string, string>,
  clear: string[] = [],
) {
  return call<ProviderCatalog>(`/api/track/providers/${encodeURIComponent(providerId)}/credentials`, {
    method: "PUT",
    body: JSON.stringify({ values, clear }),
  });
}

export function clearProviderFields(providerId: string) {
  return call<ProviderCatalog>(`/api/track/providers/${encodeURIComponent(providerId)}/credentials`, {
    method: "DELETE",
  });
}

/** Typed-but-unsaved values are tested first; a waybill runs one real query. */
export function testProviderConnection(
  providerId: string,
  values: Record<string, string>,
  trackingNo = "",
) {
  return call<ProviderTestResult>(`/api/track/providers/${encodeURIComponent(providerId)}/test`, {
    method: "POST",
    body: JSON.stringify({ values, trackingNo }),
  });
}
