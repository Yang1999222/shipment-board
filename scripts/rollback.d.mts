export function upgradeSnapshotFor(safetyDir: string, version: string): { name: string; file: string; at: Date } | null;
export function agoText(ms: number): string;
export function rollbackAdvice(entered: { label: string; count: number }[] | null, sinceMs: number): { codeOnly: boolean; summary: string };
export function readChoice(raw: unknown): "code" | "data" | "cancel";
