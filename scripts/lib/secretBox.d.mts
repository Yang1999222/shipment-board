export type SealedBox = { v: 1; iv: string; tag: string; data: string };
export function secretKeyPath(settingsPath: string, env?: Record<string, string | undefined>): string;
export function seal(plain: string, keyPath: string): SealedBox;
export function open(box: unknown, keyPath: string): string | null;
export function isSealedBox(v: unknown): v is SealedBox;
export function openField(v: unknown, keyPath: string): { text: string | null; plain: boolean };
