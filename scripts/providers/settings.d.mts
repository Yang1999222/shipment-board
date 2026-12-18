export type ProviderSettings = {
  active: string | null;
  credentials: Record<string, Record<string, string>>;
  updatedAt: string | null;
};
export function settingsPath(): string;
export function readProviderSettings(): ProviderSettings;
export function setActiveProvider(providerId: string | null): ProviderSettings;
export function saveProviderCredentials(
  providerId: string,
  values: Record<string, string>,
  clear?: string[],
): ProviderSettings;
export function clearProviderCredentials(providerId: string): ProviderSettings;
