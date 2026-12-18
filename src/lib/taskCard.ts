import { shanghaiMinute } from "./shanghaiTime.ts";
import { REVIEW_REASON_LABEL, type ApiReviewItem } from "./reviewApi.ts";
import {
  buildReviewCard,
  type ReviewCardView,
  type ReviewSourceMail,
} from "./reviewCard.ts";
import { TASK_TYPE_LABEL, type ApiTask } from "./tasksApi.ts";

export type TaskCardView = {
  title: string;
  typeLabel: string;
  queuedAtLabel: string;
  sourceLabel: string;
  missing: string[];
  trackingNo: string;
  platform: string;
  snippet: string;
  reviewId: string | null;
  searchText: string;
  hasTracking: boolean;
  sourceKind: ReviewCardView["sourceKind"] | "task";
  mailboxUrl: string | null;
  mailboxLabel: string | null;
};

function formatQueued(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return "入队时间未知";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "入队时间未知";
  const abs = shanghaiMinute(ms);
  const delta = nowMs - ms;
  if (delta < 60_000) return `刚刚入队 · ${abs}`;
  if (delta < 3600_000) return `${Math.floor(delta / 60_000)} 分钟前入队 · ${abs}`;
  if (delta < 86400_000) {
    return `${Math.floor(delta / 3600_000)} 小时前入队 · ${abs}`;
  }
  if (delta < 7 * 86400_000) {
    return `${Math.floor(delta / 86400_000)} 天前入队 · ${abs}`;
  }
  return `入队 ${abs}`;
}

export function buildTaskCard(
  task: ApiTask & {
    review?: (Partial<ApiReviewItem> & { sourceMail?: ReviewSourceMail | null }) | null;
  },
  opts?: {
    reviewById?: Map<string, ApiReviewItem>;
    nowMs?: number;
  },
): TaskCardView {
  const nowMs = opts?.nowMs ?? Date.now();
  const reviewId =
    task.objectType === "review_item" && task.objectId ? task.objectId : null;
  const linked =
    task.review ||
    (reviewId && opts?.reviewById ? opts.reviewById.get(reviewId) : null) ||
    null;

  if (linked) {
    const card = buildReviewCard(
      {
        id: linked.id || reviewId || task.id,
        reason: linked.reason || "review",
        candidates: linked.candidates ?? [],
        proposed: linked.proposed ?? {},
        sourceRecordId: linked.sourceRecordId ?? null,
        status: linked.status || "open",
        resolution: linked.resolution ?? null,
        resolvedBy: linked.resolvedBy ?? null,
        resolvedAt: linked.resolvedAt ?? null,
        createdAt: linked.createdAt || task.createdAt,
        sourceMail: linked.sourceMail,
      },
      { nowMs },
    );
    const reasonLabel =
      REVIEW_REASON_LABEL[linked.reason || ""] || linked.reason || "待核实";
    // Prefer human subject over raw "核实：missing_keys"
    const title =
      card.title && card.title !== "（无标题）"
        ? card.title
        : task.title.replace(/^核实：/, `${reasonLabel} · `);
    return {
      title,
      typeLabel: reasonLabel,
      queuedAtLabel: formatQueued(task.createdAt, nowMs),
      sourceLabel: card.sourceLabel,
      missing: card.missing,
      trackingNo: card.trackingNo,
      platform: card.platform,
      snippet: card.snippet,
      reviewId,
      hasTracking: card.hasTracking,
      sourceKind: card.sourceKind,
      mailboxUrl: card.mailboxUrl,
      mailboxLabel: card.mailboxLabel,
      searchText: [task.title, title, card.searchText, task.type]
        .filter(Boolean)
        .join("\n")
        .toLowerCase(),
    };
  }

  const typeLabel = TASK_TYPE_LABEL[task.type] || task.type;
  return {
    title: task.title,
    typeLabel,
    queuedAtLabel: formatQueued(task.createdAt, nowMs),
    sourceLabel: taskSourceLabel(task.source),
    missing: [],
    trackingNo: "",
    platform: "",
    snippet: "",
    mailboxUrl: null,
    mailboxLabel: null,
    reviewId,
    hasTracking: false,
    sourceKind: "task",
    searchText: [task.title, task.type, task.source].join("\n").toLowerCase(),
  };
}

export function filterTaskCards(
  tasks: ApiTask[],
  opts: {
    reviewById?: Map<string, ApiReviewItem>;
    type?: string;
    facet?: "all" | "has_tracking" | "no_tracking" | "mail" | "notion";
    query?: string;
    nowMs?: number;
  },
): Array<{ task: ApiTask; card: TaskCardView }> {
  const type = opts.type || "all";
  const facet = opts.facet || "all";
  const q = (opts.query || "").trim().toLowerCase();
  return tasks
    .filter((t) => t.status === "open")
    .map((task) => ({
      task,
      card: buildTaskCard(task, {
        reviewById: opts.reviewById,
        nowMs: opts.nowMs,
      }),
    }))
    .filter(({ task, card }) => {
      if (type !== "all" && task.type !== type) return false;
      if (facet === "has_tracking" && !card.hasTracking) return false;
      if (facet === "no_tracking" && card.hasTracking) return false;
      if (facet === "mail" && card.sourceKind !== "mail") return false;
      if (facet === "notion" && card.sourceKind !== "notion") return false;
      if (q && !card.searchText.includes(q)) return false;
      return true;
    });
}

/** Moves the row with this task id to the front; other rows keep their order. */
export function pinFirst<T extends { task: { id: string } }>(rows: T[], id: string): T[] {
  const i = rows.findIndex((r) => r.task.id === id);
  if (i <= 0) return rows;
  return [rows[i], ...rows.slice(0, i), ...rows.slice(i + 1)];
}

/** Where a task came from, in words (the API keeps short codes such as "manual"). */
export function taskSourceLabel(source: string | null | undefined): string {
  const s = String(source || "").trim();
  if (!s || s === "manual") return "手动添加";
  if (s === "review") return "核实";
  if (s === "mail" || s === "imap") return "邮件";
  if (s === "manual_import") return "手动导入";
  if (s === "webhook") return "接口推送";
  if (s.startsWith("notion")) return "Notion";
  return s;
}
