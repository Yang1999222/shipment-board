/** 待办对接的请求：15 秒超时，连不上、太频繁时停下这一轮。测试里换成假服务。 */
import { TaskSyncError } from "./types.ts";

type Fetch = typeof fetch;
let impl: Fetch = (...a) => fetch(...a);
export function setTaskSyncFetchForTests(f: Fetch | null) {
  impl = f ?? ((...a) => fetch(...a));
}

export async function requestJson(name: string, url: string, init: RequestInit): Promise<{ status: number; json: any }> {
  let res: Response;
  try {
    res = await impl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new TaskSyncError(`连不上${name}，检查网络后再试`, true);
  }
  if (res.status === 429 || res.status === 529) throw new TaskSyncError(`${name}说请求太频繁，稍后会自动再试`, true);
  return { status: res.status, json: (await res.json().catch(() => ({}))) ?? {} };
}
