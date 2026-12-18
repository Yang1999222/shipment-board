import type { ProviderEntry } from "./types.d.mts";
export const ENV_17_KEY: string;
export const PROVIDER_CATEGORIES: { id: string; name: string; blurb: string }[];
export const PROVIDERS: ProviderEntry[];
export function findProvider(id: string): ProviderEntry | null;
