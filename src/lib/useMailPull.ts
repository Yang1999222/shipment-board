import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { windowShort, type MailWindow } from "../domain/mailWindow.ts";
import {
  fetchMailState,
  mailPullSummary,
  mailStateKey,
  prefsWindow,
  pulledMails,
  pullMail,
  readMailPullPrefs,
  stopMailSync,
  sumMailCounts,
  writeMailPullPrefs,
  type MailPullPrefs,
  type MailPullResult,
} from "./mailApi.ts";

/** 主界面每次从「最近 7 天」起选；接着上次往下拉用「立即同步」。 */
const ONE_OFF_PREFS: MailPullPrefs = { preset: "7d", window: null, unreadOnly: false };

/**
 * 拉邮件的状态和动作，「录入与运维」的邮件卡片和主界面同步栏共用（v3）。
 * remember = 记住选的范围（录入与运维）；不记的那边不会改动记住的范围。
 */
export function useMailPull({
  enabled,
  remember,
  onSynced,
}: {
  enabled: boolean;
  remember: boolean;
  onSynced?: () => void | Promise<void>;
}) {
  const qc = useQueryClient();
  const [pulling, setPulling] = useState(false);
  const [msg, setMsg] = useState("");
  /** 刚拉进来的那几封：「收到的邮件」打开哪一次、按钮怎么写 */
  const [pulled, setPulled] = useState<ReturnType<typeof pulledMails>>(null);
  const [prefs, setPrefs] = useState<MailPullPrefs>(() => (remember ? readMailPullPrefs() : ONE_OFF_PREFS));
  const { data: view, error } = useQuery({
    queryKey: mailStateKey,
    queryFn: fetchMailState,
    enabled,
    refetchInterval: (q) => (pulling || q.state.data?.running ? 1000 : 30_000),
  });
  const running = view?.running ?? null;

  function savePrefs(next: MailPullPrefs) {
    setPrefs(next);
    if (remember) writeMailPullPrefs(next);
  }

  /** 按 use（默认当前选的范围）拉；给了 windows 就按那几段从早到晚依次拉。 */
  async function pull({ windows, use = prefs }: { windows?: MailWindow[]; use?: MailPullPrefs } = {}) {
    setPulling(true);
    setMsg("");
    setPulled(null);
    const pulls: MailPullResult[] = [];
    // Let the poll see the run start.
    setTimeout(() => void qc.invalidateQueries({ queryKey: mailStateKey }), 300);
    try {
      if (windows && windows.length > 1) {
        // v2.34.0 分两次拉取: one window after another, oldest first.
        const sum = { fetched: 0, inserted: 0, duplicates: 0, recognized: 0, review: 0 };
        let done = 0;
        let last: MailPullResult | null = null;
        const bad: NonNullable<MailPullResult["mailboxes"]> = [];
        for (const w of windows) {
          setMsg(`分 ${windows.length} 次拉取：正在拉第 ${done + 1} 次（${windowShort(w)}）…`);
          last = await pullMail({ window: w, unreadOnly: use.unreadOnly, mailboxId: use.mailboxId });
          pulls.push(last);
          setPulled(pulledMails(pulls));
          if (!last.ok || last.deferred) break;
          done += 1;
          sum.fetched += last.fetched ?? 0;
          sum.inserted += last.inserted ?? 0;
          sum.duplicates += last.duplicates ?? 0;
          sum.recognized += last.recognized ?? 0;
          sum.review += last.review ?? 0;
          for (const m of last.mailboxes ?? []) if (!m.ok && !bad.some((b) => b.id === m.id)) bad.push(m);
          await qc.invalidateQueries({ queryKey: mailStateKey });
          if (last.stopped) break;
        }
        const whole = done === windows.length && !last?.stopped;
        const tail = mailPullSummary({ ok: true, ...sum, mailboxes: bad, counts: sumMailCounts(pulls) }).replace(/^拉取完成：/, "");
        setMsg(
          whole
            ? `分 ${windows.length} 次拉取完成：${tail}`
            : `拉了 ${done} / ${windows.length} 次${last && !last.ok ? `，第 ${done + 1} 次失败：${last.message || "拉取失败"}` : last?.deferred ? `，${last.message || "其余已排队"}` : "，已停止"}${done ? `（${tail}）` : ""}`,
        );
        if (done) await onSynced?.();
        return;
      }
      const r = await pullMail({ window: windows?.[0] ?? prefsWindow(use), unreadOnly: use.unreadOnly, mailboxId: use.mailboxId });
      setMsg(r.ok ? mailPullSummary(r) : r.message || "拉取失败");
      setPulled(pulledMails([r]));
      if (r.ok) await onSynced?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setPulling(false);
      await qc.invalidateQueries({ queryKey: mailStateKey });
    }
  }

  async function stop() {
    const r = await stopMailSync().catch(() => null);
    if (r && !r.stopping) setMsg(r.message);
    await qc.invalidateQueries({ queryKey: mailStateKey });
  }

  return { view, error, running, pulling, busy: pulling || Boolean(running), prefs, savePrefs, msg, pulled, pull, stop };
}

export type MailPull = ReturnType<typeof useMailPull>;
