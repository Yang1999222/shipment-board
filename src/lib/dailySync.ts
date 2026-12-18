import { boardFetch } from "./boardFetch.ts";

export type TrackPollResult = {
  ok: boolean;
  message?: string;
  polled?: number;
  inserted?: number;
  runId?: string;
  runStatus?: string;
  failed?: number;
  skipped?: number;
};

export type DailyStep = "ok" | "failed" | "skipped";

/** POST /api/sync/daily — mail, track poll and due Notion jobs, run by the server. */
export type DailySyncResult = {
  ok: boolean;
  runId?: string;
  runStatus?: "ok" | "partial" | "failed";
  steps?: { mail: DailyStep; track: DailyStep; notion: DailyStep };
  summary: string;
  message?: string;
};

export async function pollActiveTracks(opts?: {
  mode?: string;
}): Promise<TrackPollResult> {
  const res = await boardFetch("/api/track/poll", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: opts?.mode || "manual" }),
  });
  let data: TrackPollResult = { ok: false };
  try {
    data = (await res.json()) as TrackPollResult;
  } catch {
    return { ok: false, message: `查件轮询失败（HTTP ${res.status}）` };
  }
  if (!res.ok && res.status !== 207 && !data.message) {
    return { ok: false, message: `查件轮询失败（HTTP ${res.status}）` };
  }
  return { ...data, ok: data.ok !== false };
}

/**
 * Run the daily sync now. The server also runs it on its own schedule
 * (DAILY_SYNC_MINUTES, default 6 h); the page no longer starts it on open.
 */
export async function runDailySync(): Promise<DailySyncResult> {
  const res = await boardFetch("/api/sync/daily", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  let data: Partial<DailySyncResult> & { message?: string } = {};
  try {
    data = (await res.json()) as typeof data;
  } catch {
    return { ok: false, summary: `同步失败（HTTP ${res.status}）` };
  }
  if (!res.ok) {
    return {
      ok: false,
      summary: data.message || `同步失败（HTTP ${res.status}）`,
      message: data.message,
    };
  }
  return { ...data, ok: data.ok === true, summary: data.summary || "未执行任何同步" };
}
