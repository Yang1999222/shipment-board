export function fetchTags<T extends { ok: boolean }>(run: (args: string[]) => T | Promise<T>, pauseMs?: number): Promise<T>;
