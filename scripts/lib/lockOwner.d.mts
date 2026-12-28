export type LockOwner = { name: string; /** 毫秒；查不到是 NaN */ startedAt: number };
export function ownerAlive(lock: { pid?: unknown; acquiredAt?: string } | null | undefined, look?: (pid: number) => LockOwner | null): boolean;
