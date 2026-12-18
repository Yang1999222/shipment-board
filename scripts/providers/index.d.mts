import type { ProviderAdapter, ProviderEntry, ProviderResult } from "./types.d.mts";
import type { ProviderSettings } from "./settings.d.mts";

export type ResolvedProvider = {
  provider: ProviderAdapter;
  entry: ProviderEntry | null;
  creds: Record<string, string>;
  reason: string;
  hasCredentials: boolean;
  manual: boolean;
  missing: string[];
  warning?: string;
};

export type ProviderFieldStatus = {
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
  value?: string;
};

export type ProviderCatalog = {
  active: string;
  manual: boolean;
  selected: string | null;
  categories: { id: string; name: string; blurb: string }[];
  providers: {
    id: string;
    name: string;
    category: string;
    blurb: string;
    website: string;
    docs: string;
    keyHelp: string;
    pricing: string;
    fields: ProviderFieldStatus[];
    configured: boolean;
    canPing: boolean;
  }[];
};

export type ProviderTestResult = {
  ok: boolean;
  verdict: string;
  errorClass?: string;
  message: string;
  events?: { time: string; description: string; location?: string }[];
  ms?: number;
};

export function credentialsFor(
  entry: ProviderEntry,
  overrides?: Record<string, string>,
  settings?: ProviderSettings,
): Record<string, string>;
export function missingFields(entry: ProviderEntry, creds: Record<string, string>): string[];
export function resolveProvider(): ResolvedProvider;
export function providerCatalog(): ProviderCatalog;
export function publicProviderStatus(): Record<string, unknown> & {
  activeProvider: string;
  activeProviderName: string;
  hasCredentials: boolean;
};
export function queryWithActiveProvider(trackingNo: string, carrierHint?: string): Promise<ProviderResult>;
export function testProvider(
  providerId: string,
  overrides?: Record<string, string>,
  trackingNo?: string,
): Promise<ProviderTestResult>;
export function classifyProviderError(input?: Record<string, unknown>): string | null;
export function withProviderErrorClass<T extends object>(result: T, extras?: Record<string, unknown>): T & { errorClass?: string };
