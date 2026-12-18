/** Shared types for the provider .mjs modules (see catalog.mjs). */
export type ProviderEvent = { time: string; description: string; location?: string };

export type ProviderResult = {
  ok: boolean;
  events: ProviderEvent[];
  carrier?: string;
  status?: string;
  message?: string;
  provider: string;
  errorClass?: string;
  errorLabel?: string;
  raw?: unknown;
  providerMeta?: { id: string; reason: string; warning?: string };
};

export type ProviderField = {
  key: string;
  label: string;
  env: string;
  secret: boolean;
  required: boolean;
  type?: "text" | "select";
  options?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
};

export type ProviderAdapter = {
  id: string;
  name: string;
  query(
    trackingNo: string,
    carrierHint?: string,
    apiKey?: string,
    creds?: Record<string, string>,
  ): Promise<ProviderResult>;
};

export type ProviderEntry = {
  id: string;
  name: string;
  category: "international" | "domestic" | "carrier" | "demo";
  blurb: string;
  website: string;
  docs: string;
  keyHelp: string;
  pricing: string;
  fields: ProviderField[];
  adapter: ProviderAdapter;
  ping: ((creds: Record<string, string>) => Promise<{ ok: boolean; message: string }>) | null;
};
