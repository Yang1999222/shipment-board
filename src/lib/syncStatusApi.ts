import { boardFetch } from "./boardFetch.ts";
import type { SyncRunView } from "./syncHealth.ts";

/** GET /api/sync/status：最近一次邮件、查件、每日同步，和下次自动同步的时间。 */
export type SyncStatus = {
  ok: boolean;
  message?: string;
  latest?: { mail_sync?: SyncRunView | null; track_poll?: SyncRunView | null };
  daily?: {
    latest?: { id: string; mode: string; status: string; startedAt?: string; finishedAt?: string | null; error?: string | null } | null;
    lastOkAt?: string | null;
    /** 最近一次同步，个别包裹没查到也算（v3.4.1） */
    lastRunAt?: string | null;
    schedule?: {
      enabled: boolean;
      everyMinutes: number;
      nextAt: string | null;
      /** nextAt 是网络没通以后的自动补查（v3.4.1） */
      retry?: boolean;
      /** 「每天 08:00、20:00」「每 6 小时」 */
      label?: string;
      mode?: "interval" | "times" | "off";
    };
  };
  mailConfigured?: boolean;
  /** 异地备份停了或好几天没更新：要提醒的那句话。只给管理员。 */
  backupProblem?: string | null;
};

export async function fetchSyncStatus(): Promise<SyncStatus> {
  try {
    const res = await boardFetch("/api/sync/status");
    return (await res.json()) as SyncStatus;
  } catch {
    return { ok: false, message: "无法连接同步接口" };
  }
}
