/** 待办对接（飞书、Notion、Google Tasks）：页面和服务端共用的类型和名字。 */

export const TASK_PROVIDERS = ["feishu", "notion", "google_tasks"] as const;
export type TaskProvider = (typeof TASK_PROVIDERS)[number];

export const TASK_PROVIDER_LABEL: Record<TaskProvider, string> = {
  feishu: "飞书",
  notion: "Notion",
  google_tasks: "Google Tasks",
};

export function isTaskProvider(v: unknown): v is TaskProvider {
  return typeof v === "string" && Object.hasOwn(TASK_PROVIDER_LABEL, v);
}

/** 一家的状态。密钥、令牌从不返回，只说填没填。 */
export type TaskProviderStatus = {
  provider: TaskProvider;
  /** 应用凭据 / 令牌填好了 */
  configured: boolean;
  /** 授权可用，能同步 */
  connected: boolean;
  /** 授权过期，要重新连接 */
  expired: boolean;
  enabled: boolean;
  /** 连的是哪个：Notion 数据库名、Google 账号 */
  detail: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  syncing: boolean;
  /** 看板上还没完成的有几条是从这里来的 */
  openTasks: number;
};

export type TaskSyncStatus = {
  providers: TaskProviderStatus[];
  /** 飞书后台「安全设置 → 重定向 URL」要填的地址 */
  feishuRedirectUri: string;
};

export type TaskSyncResult = {
  ok: boolean;
  /** 新拉进来的 */
  added: number;
  /** 按外面改了看板的 */
  pulled: number;
  /** 按看板改了外面的 */
  pushed: number;
  /** 这次没做完，下次接着做的 */
  pending: number;
  message?: string;
};
