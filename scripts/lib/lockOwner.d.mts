export type LockOwner = { name: string; /** 毫秒；查不到是 NaN */ startedAt: number };
export function ownerAlive(lock: { pid?: unknown; acquiredAt?: string; startedAt?: number } | null | undefined, look?: (pid: number) => LockOwner | null): boolean;
/** 这个程序自己是什么时候启动的（毫秒） */
export const STARTED_AT: number;
