import { useEffect, useMemo, useRef, useState } from "react";
import {
  REVIEW_REASON_LABEL,
  cleanupNonLogisticsReviews,
  confirmTrackingReviews,
  describeReviewTrack,
  needsDone,
  needsUndo,
  resolveReviewItem,
  reviewReason,
  reviewReasonText,
  type ApiReviewItem,
} from "../lib/reviewApi.ts";
import { goToBelow } from "../lib/goToBelow.ts";
import { buildReviewCard, filterReviewCards } from "../lib/reviewCard.ts";
import { createAgainText, mailGoods, reviewAsk } from "../lib/reviewAsk.ts";
import { reviewProposedHasTracking, reviewSaysCancelled } from "../lib/reviewProposed.ts";
import { BySide } from "./BySide.tsx";
import { CopyButton } from "./CopyButton.tsx";
import type { MailTarget } from "../lib/mailNav.ts";
import { useMailRefs } from "../lib/mailRefs.ts";
import { MailLinks } from "./MailLinks.tsx";
import { ReviewAutoPanel } from "./ReviewAutoPanel.tsx";
import { ReviewChoices } from "./ReviewChoices.tsx";
import { ReviewProblem } from "./ReviewProblem.tsx";
import { undoToast, type Notify } from "./Toast.tsx";
import { AMAZON_SITE_LIST } from "../../shared/domain/amazonSite.ts";
import { NEEDS_SAFETY } from "../../shared/domain/needsAction.ts";

const PAGE_SIZE = 12;

function reviewNeedsSite(item: { reason: string; proposed?: unknown }): boolean {
  const extract = (item.proposed as { extract?: { merchant?: string } } | null | undefined)?.extract;
  return item.reason === "unknown_site" || extract?.merchant === "amazon_unknown";
}

export function ReviewQueue({
  items,
  apiOnline,
  onChanged,
  onOpenOrder,
  onOpenMail,
  focusReviewId = null,
  onFocusHandled,
  notify,
}: {
  items: ApiReviewItem[];
  apiOnline: boolean;
  onChanged: (hint?: { orderId?: string; ordersUnchanged?: boolean }) => void | Promise<void>;
  onOpenOrder?: (info: { orderId: string; packageId?: string }) => void;
  onOpenMail?: (target: MailTarget) => void;
  focusReviewId?: string | null;
  onFocusHandled?: () => void;
  /** 提示条，「办好了」点错了能撤销 */
  notify?: Notify;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [confirmingTrack, setConfirmingTrack] = useState(false);
  const [msg, setMsg] = useState("");
  /** 这一条没办成的原因，写在按钮下面；open：要去哪一单里改 */
  const [problem, setProblem] = useState<{ id: string; text: string; open?: { orderId: string; packageId?: string } } | null>(null);
  const [sitePick, setSitePick] = useState<Record<string, string>>({});
  const [linkTarget, setLinkTarget] = useState<Record<string, string>>({});
  const [reasonFilter, setReasonFilter] = useState("all");
  const [facet, setFacet] = useState<
    "all" | "has_tracking" | "no_tracking" | "mail" | "notion"
  >("all");
  const [query, setQuery] = useState("");
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // 本次打开页面后处理过的记录（v2.2.0，设计稿「最近已处理」）：列表只取未处理项，
  // 所以在页面里自己记着，最多 5 条。
  const [recentDone, setRecentDone] = useState<
    { id: string; title: string; status: "resolved" | "ignored"; note: string }[]
  >([]);
  // 采用后顶部的提示条（v2.2.0）：留在核实队列继续处理，需要时再去看运单。
  const [adopted, setAdopted] = useState<{
    text: string;
    /** 点了但单子没有动（包裹已经发出之类） */
    untouched: boolean;
    orderId?: string;
    packageId?: string;
  } | null>(null);

  // 提示条在最上面，按钮在下面：手机上要滚过去才看得到做了什么
  const adoptedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (adopted) adoptedRef.current?.scrollIntoView({ block: "nearest" });
  }, [adopted]);
  // 手机上详情在列表下面：点了一条就滚过去
  const railRef = useRef<HTMLElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  // 没办成的原因在按钮下面：按钮在屏幕最底下时也要看得到
  const problemRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (problem) problemRef.current?.scrollIntoView({ block: "nearest" });
  }, [problem]);

  const reasonCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of items) {
      if (item.status !== "open") continue;
      const reason = reviewReason(item);
      map.set(reason, (map.get(reason) || 0) + 1);
    }
    return map;
  }, [items]);

  const openCount = useMemo(
    () => items.filter((i) => i.status === "open").length,
    [items],
  );

  const processedRows = useMemo(() => {
    const fromList = items
      .filter((i) => i.status !== "open")
      .map((item) => ({
        id: item.id,
        title: buildReviewCard(item).title,
        status: item.status,
        note: "",
      }));
    const seen = new Set(recentDone.map((d) => d.id));
    return [...recentDone, ...fromList.filter((d) => !seen.has(d.id))].slice(0, 5);
  }, [items, recentDone]);

  const trackingConfirmCount = useMemo(
    () =>
      items.filter(
        (i) =>
          i.status === "open" &&
          (i.reason === "missing_keys" || i.reason === "extract_fail") &&
          !i.sameTracking &&
          !i.needs &&
          !reviewSaysCancelled(i.proposed) &&
          reviewProposedHasTracking(i.proposed),
      ).length,
    [items],
  );
  const deadEnds = useMemo(() => items.filter((i) => i.status === "open" && i.deadEnd), [items]);

  const filtered = useMemo(
    () =>
      filterReviewCards(items, {
        reason: reasonFilter,
        facet,
        query,
        // 办不了的上面已经单列，排到最后
      }).sort((a, b) => Number(a.item.deadEnd ?? false) - Number(b.item.deadEnd ?? false)),
    [items, reasonFilter, facet, query],
  );

  const shown = filtered.slice(0, visible);

  const [appliedFocus, setAppliedFocus] = useState<string | null>(null);
  if (focusReviewId !== appliedFocus) {
    setAppliedFocus(focusReviewId);
    if (focusReviewId && items.some((i) => i.id === focusReviewId && i.status === "open")) {
      setReasonFilter("all");
      setFacet("all");
      setQuery("");
      setVisible(Math.max(PAGE_SIZE, items.length));
      setFlashId(focusReviewId);
      setSelectedId(focusReviewId);
    }
  }

  useEffect(() => {
    if (!focusReviewId) return;
    const timer = window.setTimeout(() => {
      document
        .getElementById(`review-${focusReviewId}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
      onFocusHandled?.();
    }, 50);
    return () => window.clearTimeout(timer);
  }, [focusReviewId, onFocusHandled]);

  useEffect(() => {
    if (!flashId) return;
    const timer = window.setTimeout(() => setFlashId(null), 1800);
    return () => window.clearTimeout(timer);
  }, [flashId]);

  // Keep selection inside the visible filtered set.
  const activeId =
    selectedId && shown.some((r) => r.item.id === selectedId)
      ? selectedId
      : shown[0]?.item.id || null;
  const active = shown.find((r) => r.item.id === activeId) || null;
  const [deadOpen, setDeadOpen] = useState(false);
  const { mails } = useMailRefs({ mails: [active?.item.sourceRecordId, ...(deadOpen ? deadEnds.map((i) => i.sourceRecordId) : [])] }, apiOnline);

  // 亚马逊邮件认不出是哪个站：建单前要选
  const needsSite = active ? reviewNeedsSite(active.item) : false;
  const pickedSite = active ? sitePick[active.item.id] : undefined;
  // 没有订单号也没有运单号的建不了单
  const createBlocked = (needsSite && !pickedSite) || Boolean(active && !active.card.trackingNo && !active.card.orderNo);
  const known = active?.item.known ?? [];
  const same = Boolean(active?.item.sameTracking && known.length);
  const ask = active ? reviewAsk(active.item) : null;
  const picking = Boolean(ask?.picking);
  /** 单子已经在看板里，点确认是并进去：不用选站点 */
  const merging = same || Boolean(ask?.merging);
  const mentioned = known.length > 0 && !same && !picking;
  /** 一般看过收起就行，新建放在后面 */
  const passing = mentioned || Boolean(ask?.returned && !picking);
  /** 退货信问的是看板里有没有这一单，先写订单号；运单号标题下面有 */
  const said = active ? (ask?.returned && active.card.orderNo) || active.card.trackingNo || active.card.orderNo : "";
  const goods = active ? mailGoods(active.item.proposed) : [];

  /** 看板里已经有这个订单号的单，再建一单要先说清楚会重复算 */
  function createAgain(id: string, action: "confirm_create" | "split") {
    if (ask?.choices.length && !window.confirm(createAgainText(active?.card.orderNo ?? "", ask.choices))) return;
    void run(id, action);
  }

  /** 有底部提示条就用它：队列长的时候，写在页尾的看不到 */
  const say = (text: string, tone?: "error") => {
    if (!text) return;
    if (notify) notify(text, tone, undefined, tone ? undefined : { durationMs: 6000 });
    else setMsg(text);
  };

  async function run(
    id: string,
    action: "ignore" | "link_existing" | "confirm_create" | "split",
    pickedOrderId?: string,
  ) {
    setMsg("");
    setProblem(null);
    const targetOrderId = action === "link_existing" ? pickedOrderId || linkTarget[id]?.trim() : undefined;
    if (action === "link_existing" && !targetOrderId) {
      setProblem({ id, text: "先填订单号，或者点上面列出来的那一单" });
      return;
    }
    setBusyId(id);
    try {
      const result = await resolveReviewItem(id, {
        action,
        platform: action === "confirm_create" || action === "split" ? sitePick[id] : undefined,
        targetOrderId,
      });
      if (!result.ok) {
        setProblem({ id, text: result.message || "处理失败", open: result.open });
        return;
      }
      const doneItem = items.find((i) => i.id === id);
      const title = (doneItem && buildReviewCard(doneItem).title) || "核实项";
      const ignored = action === "ignore";
      const said = result.said || "处理好了";
      const side = result.sideEffect as { orderId?: string; packageId?: string; linkedPackageId?: string; untouched?: boolean } | undefined;
      setRecentDone((prev) =>
        [
          { id, title, status: (ignored ? "ignored" : "resolved") as "resolved" | "ignored", note: ignored ? "" : said },
          ...prev.filter((d) => d.id !== id),
        ].slice(0, 5),
      );
      setAdopted(ignored ? null : { text: said, untouched: Boolean(side?.untouched), orderId: side?.orderId, packageId: side?.packageId || side?.linkedPackageId });
      say(ignored ? "已收起，看板没有改动。" : describeReviewTrack(result.track));
      await onChanged(ignored ? { ordersUnchanged: true } : { orderId: side?.orderId });
    } catch (err) {
      setProblem({ id, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  }

  /** 要你办的事办好了：只收这一封 */
  async function finishNeed(item: ApiReviewItem) {
    setMsg("");
    setProblem(null);
    setBusyId(item.id);
    try {
      const { ids } = await needsDone([item.id]);
      setRecentDone((prev) => [{ id: item.id, title: buildReviewCard(item).title, status: "resolved" as const, note: "办好了" }, ...prev.filter((d) => d.id !== item.id)].slice(0, 5));
      setAdopted(null);
      const said = "收起来了。同一个编号再来新的信，首页会重新提醒";
      if (notify && ids.length) notify(said, undefined, ...undoToast(() => void undoNeed(ids)));
      else say(`${said}。`);
      await onChanged({ ordersUnchanged: true });
    } catch (err) {
      setProblem({ id: item.id, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  }

  async function undoNeed(ids: string[]) {
    try {
      await needsUndo(ids);
      setRecentDone((prev) => prev.filter((d) => !ids.includes(d.id)));
      notify?.("放回来了");
      await onChanged({ ordersUnchanged: true });
    } catch (err) {
      notify?.(err instanceof Error ? err.message : String(err), "error");
    }
  }

  /** 收起办不了的：付款营销类，和没有单号的。 */
  async function clean() {
    setCleaning(true);
    setMsg("");
    try {
      const result = await cleanupNonLogisticsReviews();
      if (!result.ok) return say(result.message || "清理失败", "error");
      say(result.ignored ? `收起了 ${result.ignored} 封办不了的信` : "没有要收起的");
      await onChanged({ ordersUnchanged: true });
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setCleaning(false);
    }
  }

  /** 主按钮不会新建的，选站点放到「关联与拆分」里：只有真要另建一单才用得上 */
  const siteAside = merging || (picking && !ask?.split);
  const sitePicker = active && needsSite && !ask?.cancelling ? (
    <div className="review-site-pick" role="group" aria-label="亚马逊站点">
      <span className="field-hint">这封邮件认不出是哪个亚马逊站，建单前请选：</span>
      {AMAZON_SITE_LIST.map((site) => (
        <button
          key={site.site}
          type="button"
          className={pickedSite === site.platform ? "btn-primary btn-sm" : "btn-secondary btn-sm"}
          aria-pressed={pickedSite === site.platform}
          disabled={busyId === active.item.id}
          onClick={() => setSitePick((prev) => ({ ...prev, [active.item.id]: site.platform }))}
        >
          {site.label}
        </button>
      ))}
    </div>
  ) : null;

  return (
    <section className="section review-section review-stitch" aria-labelledby="review-heading">
      <div className="section-label">
        <h2 id="review-heading">核实队列</h2>
        <p>
          {apiOnline ? (
            <>
              待处理 {openCount} 项 · <BySide side="左列选记录，右侧对比当前值与候选值" stacked="点一条记录，下面对比当前值与候选值" />
            </>
          ) : (
            "服务端离线，核实队列暂不可用"
          )}
        </p>
      </div>

      {adopted ? (
        <div ref={adoptedRef} className="review-adopted" role="status" data-tone={adopted.untouched ? "warn" : undefined}>
          <span className="review-adopted-icon" aria-hidden="true">{adopted.untouched ? "!" : "✓"}</span>
          <span>{adopted.text}</span>
          {adopted.orderId && onOpenOrder ? (
            <button
              type="button"
              className="review-adopted-link"
              onClick={() =>
                onOpenOrder({ orderId: adopted.orderId!, packageId: adopted.packageId })
              }
            >
              查看运单 ›
            </button>
          ) : null}
          <button
            type="button"
            className="review-adopted-close"
            aria-label="关闭提示"
            onClick={() => setAdopted(null)}
          >
            ×
          </button>
        </div>
      ) : null}

      {apiOnline && deadEnds.length ? (
        <div className="review-dead" role="group" aria-label="没有单号的信">
          <p>
            <strong>{deadEnds.length} 封信里没有单号</strong>
            <small>也没说要你办什么，建不了单，也对不上单。以后这样的信不再放进来。</small>
          </p>
          <button type="button" className="btn-secondary btn-sm" disabled={cleaning || busyId !== null} onClick={() => void clean()}>{cleaning ? "正在收起…" : `收起这 ${deadEnds.length} 封`}</button>
          <details onToggle={(e) => setDeadOpen(e.currentTarget.open)}>
            <summary>看看是哪些</summary>
            <ul>{deadEnds.map((i) => <li key={i.id}>{buildReviewCard(i).title} <MailLinks mail={mails[i.sourceRecordId ?? ""]} /></li>)}</ul>
          </details>
        </div>
      ) : null}

      {apiOnline && openCount > 0 ? (
        <details className="review-advanced">
          <summary>批量处理与筛选</summary>
          <div className="mail-actions">
          <button type="button" className="btn-ghost" disabled={cleaning || confirmingTrack || busyId !== null} onClick={() => void clean()}>
            {cleaning ? "清理中…" : "收起付款和广告信"}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={
              confirmingTrack || cleaning || busyId !== null || trackingConfirmCount === 0
            }
            onClick={() => {
              if (
                !window.confirm(
                  `给 ${trackingConfirmCount} 封有运单号、没订单号的信各建一单（用运单号当订单号）。看板里已经有的不会重复建。继续？`,
                )
              ) {
                return;
              }
              void (async () => {
                setConfirmingTrack(true);
                setMsg("");
                try {
                  const result = await confirmTrackingReviews();
                  if (!result.ok) {
                    say(result.message || "批量确认失败", "error");
                    return;
                  }
                  say(
                    `已确认建单 ${result.created ?? 0} 项` +
                      (result.failed ? `，失败 ${result.failed}` : "") +
                      `（扫描 ${result.scanned ?? 0}）`,
                  );
                  await onChanged();
                } catch (err) {
                  say(err instanceof Error ? err.message : String(err), "error");
                } finally {
                  setConfirmingTrack(false);
                }
              })();
            }}
          >
            {confirmingTrack
              ? "确认建单中…"
              : `有运单号、没订单号的，全部建单（${trackingConfirmCount}）`}
          </button>
          </div>
        <div className="review-toolbar">
          <div className="review-filters" role="tablist" aria-label="核实原因">
            <button
              type="button"
              className="chip"
              data-active={reasonFilter === "all" ? "true" : undefined}
              onClick={() => {
                setReasonFilter("all");
                setVisible(PAGE_SIZE);
              }}
            >
              全部 {openCount}
            </button>
            {[...reasonCounts.entries()].map(([reason, count]) => (
              <button
                key={reason}
                type="button"
                className="chip"
                data-active={reasonFilter === reason ? "true" : undefined}
                onClick={() => {
                  setReasonFilter(reason);
                  setVisible(PAGE_SIZE);
                }}
              >
                {REVIEW_REASON_LABEL[reason] || reason} {count}
              </button>
            ))}
          </div>
          <div className="review-filters" role="tablist" aria-label="核实面">
            {(
              [
                ["all", "不限"],
                ["has_tracking", "有运单"],
                ["no_tracking", "无运单"],
                ["mail", "邮件"],
                ["notion", "Notion"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="chip chip-muted"
                data-active={facet === key ? "true" : undefined}
                onClick={() => {
                  setFacet(key);
                  setVisible(PAGE_SIZE);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="field review-search">
            <span className="visually-hidden">搜索核实项</span>
            <input
              value={query}
              placeholder="搜主题 / 运单 / 平台 / 商品"
              onChange={(e) => {
                setQuery(e.target.value);
                setVisible(PAGE_SIZE);
              }}
            />
          </label>
        </div>
        </details>
      ) : null}

      {!apiOnline ? (
        <p className="empty">启动 API 后可处理冲突与待核实项。</p>
      ) : openCount === 0 ? (
        <p className="empty">没有要核实的。认不准的邮件会自动放到这里。</p>
      ) : filtered.length === 0 ? (
        <p className="empty">当前筛选无结果，试试改原因或清空搜索。</p>
      ) : (
        <div className="review-split">
          <aside ref={railRef} className="review-rail" aria-label="待核实记录列表">
            <header className="review-rail-head">
              <h3>待核实记录</h3>
              <span className="tools-review-pill">⏱ {filtered.length} 条待处理</span>
            </header>
            <ul className="review-rail-list">
              {shown.map(({ item, card }) => (
                <li key={item.id}>
                  <button
                    type="button"
                    id={`review-${item.id}`}
                    className="review-rail-item"
                    aria-current={item.id === activeId ? "true" : undefined}
                    data-flash={flashId === item.id ? "true" : undefined}
                    onClick={() => {
                      setSelectedId(item.id);
                      goToBelow(railRef.current, detailRef.current);
                    }}
                  >
                    <div className="review-rail-top">
                      <strong>{card.title}</strong>
                      {card.trackingNo ? (
                        <span className="review-rail-tail mono">
                          尾号 {card.trackingNo.slice(-4)}
                        </span>
                      ) : null}
                    </div>
                    <span className="review-rail-reason">
                      <span className="review-rail-chip">
                        {reviewReasonText(item)}{item.needs ? "" : " · 待核实"}
                      </span>
                    </span>
                    <div className="review-rail-meta">
                      <span>{card.sourceLabel}</span>
                      <span>{card.queuedAtLabel}</span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
            {visible < filtered.length ? (
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => setVisible((n) => n + PAGE_SIZE)}
              >
                再显示 {Math.min(PAGE_SIZE, filtered.length - visible)} 条
              </button>
            ) : null}
            {processedRows.length > 0 ? (
              <div className="review-rail-processed">
                <h4>最近已处理</h4>
                <ul>
                  {processedRows.map((row) => (
                    <li key={row.id}>
                      <span className="review-rail-processed-title">{row.title}</span>
                      <span className="review-rail-processed-badge" data-status={row.status}>
                        {row.status === "ignored"
                          ? "已忽略"
                          : row.status === "resolved"
                            ? "✓ 已处理"
                            : "已处理"}
                      </span>
                      {row.note ? (
                        <span className="review-rail-processed-note">{row.note}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </aside>

          <div ref={detailRef} className="review-detail" aria-label="字段核实对比">
            {active ? (
              <>
                <header className="review-detail-head">
                  <div>
                    <h3>
                      {active.card.product || active.card.title}
                      <span className="review-detail-subject">
                        {" "}
                        · {reviewReasonText(active.item)}
                      </span>
                    </h3>
                    <p className="field-hint review-detail-route">
                      {active.card.platform ? `${active.card.platform}` : ""}
                      {active.card.trackingNo
                        ? `${active.card.platform ? " · " : ""}单号 ${active.card.trackingNo}`
                        : ""}
                      {active.card.snippet ? ` · ${active.card.snippet}` : ""}
                    </p>
                  </div>
                  <MailLinks key={active.item.id} mail={mails[active.item.sourceRecordId ?? ""]} />
                </header>

                {active.item.needs ? (
                  <div className="review-needs" role="note" aria-label="要你办的">
                    <p>
                      <strong>{active.item.needs.text}</strong>
                      {active.item.needs.warning ? <span className="form-msg-warn">{active.item.needs.warning}</span> : null}
                      <small>{NEEDS_SAFETY}。</small>
                    </p>
                    <span className="review-needs-act">
                      <button type="button" className="btn-primary btn-sm" disabled={busyId === active.item.id} onClick={() => void finishNeed(active.item)}>{busyId === active.item.id ? "在收…" : "办好了"}</button>
                    </span>
                  </div>
                ) : null}

                <div className="review-compare">
                  <div className="review-compare-card">
                    <span className="review-compare-label">当前台账值</span>
                    <p className="review-compare-value mono">
                      {ask?.choices.length
                        ? `看板里有 ${ask.choices.length} 张单`
                        : ask?.cancelling || (ask?.returned && !known.length)
                        ? "看板里没找到"
                        : same
                        ? "看板里已经有这个单号"
                        : mentioned
                        ? `看板里已有 ${known.length} 单`
                        : active.card.missing.length
                        ? "待回传"
                        : active.card.orderNo || "—"}
                    </p>
                    <p className="field-hint">
                      {ask?.choices.length
                        ? ask.split ? "拆开记的，没有整单那张" : picking ? "是哪一单，在下面点" : <KnownOrders known={ask.choices.map((c) => ({ orderId: c.orderId, packageId: "", name: c.name }))} lead="可能是 " onOpenOrder={onOpenOrder} />
                        : ask?.cancelling || (ask?.returned && !known.length)
                          ? "可能还没记，或者订单号写法不一样"
                        : known.length ? <KnownOrders known={known} lead={same ? "在这一单上：" : "信里提到看板里的："} onOpenOrder={onOpenOrder} /> : active.card.missing.length
                        ? `待补：${active.card.missing.join("、")}`
                        : "看板里还没有这一单，可以新建，也可以填订单号关联"}
                    </p>
                  </div>
                  <div className="review-compare-card" data-tone="candidate">
                    <span className="review-compare-label">
                      来源中的候选值
                      <span className="review-compare-source">
                        {" "}
                        · {active.card.sourceLabel}
                      </span>
                    </span>
                    <div className="review-compare-value-row">
                      <p className="review-compare-value mono">
                        {said || active.card.product || "—"}
                      </p>
                      {said ? <CopyButton text={said} /> : null}
                    </div>
                    <p className="field-hint">
                      {ask?.cancelling
                        ? `来信说取消了：${goods.join("、") || "没写是哪样，按整单算"}`
                        : active.card.snippet
                        ? active.card.snippet
                        : [
                            active.card.platform && `平台 ${active.card.platform}`,
                            active.card.product,
                          ]
                            .filter(Boolean)
                            .join(" · ") || "确认采用后写入清单台账"}
                    </p>
                  </div>
                </div>

                {ask && picking ? <ReviewChoices ask={ask} busy={busyId === active.item.id} onPick={(orderId) => void run(active.item.id, "link_existing", orderId)} onOpenOrder={onOpenOrder} /> : null}

                {siteAside ? null : sitePicker}

                <div className="review-detail-actions review-detail-actions-stitch">
                  <button
                    type="button"
                    className={ask?.split || passing ? "btn-primary" : picking ? "btn-secondary" : "btn-ghost"}
                    disabled={busyId === active.item.id}
                    onClick={() => void run(active.item.id, "ignore")}
                  >
                    {picking ? ask!.dismiss : passing ? "看过了，收起" : "暂不采用"}
                  </button>
                  {picking && !ask?.split ? null : (
                    <button
                      type="button"
                      className={ask?.split || passing ? "btn-secondary" : "btn-primary"}
                      disabled={busyId === active.item.id || (createBlocked && !merging)}
                      onClick={() => (ask?.split ? createAgain(active.item.id, "confirm_create") : void run(active.item.id, "confirm_create"))}
                    >
                      {merging ? "并进这一单 ✓" : ask?.split || passing ? "还是新建一单" : "确认采用该值 ✓"}
                    </button>
                  )}
                  <details key={active.item.id} className="review-detail-more">
                    <summary>{ask?.cancelling ? "填订单号" : "关联与拆分"}</summary>
                    <div className="review-detail-more-body">
                      <label className="field inline">
                        <span className="visually-hidden">看板里的订单号</span>
                        <input
                          placeholder="看板里的订单号"
                          value={linkTarget[active.item.id] || ""}
                          disabled={busyId === active.item.id}
                          onChange={(e) =>
                            setLinkTarget((prev) => ({
                              ...prev,
                              [active.item.id]: e.target.value,
                            }))
                          }
                        />
                      </label>
                      {siteAside ? sitePicker : null}
                      <div className="provider-actions">
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          disabled={busyId === active.item.id || !linkTarget[active.item.id]?.trim()}
                          onClick={() => void run(active.item.id, "link_existing")}
                        >
                          {ask?.cancelling ? "取消这个订单号的单" : "关联已有"}
                        </button>
                        {ask?.cancelling ? null : (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            disabled={busyId === active.item.id || createBlocked}
                            onClick={() => createAgain(active.item.id, "split")}
                          >
                            拆分新建
                          </button>
                        )}
                      </div>
                    </div>
                  </details>
                </div>
                {problem?.id === active.item.id ? <ReviewProblem ref={problemRef} text={problem.text} open={problem.open} onOpenOrder={onOpenOrder} /> : null}
                <p className="field-hint review-adopt-hint">
                  {active.item.needs
                    ? "暂不采用、新建或关联以后，首页也不再提醒这一封。"
                    : picking || (ask?.returned && !mentioned)
                    ? ask!.hint
                    : same || (merging && !mentioned)
                    ? "并进去不会再建一单；真要另建一单，点「关联与拆分 → 拆分新建」。"
                    : mentioned
                      ? "这封信说的是看板里已有的包裹，一般看过收起就行。"
                      : "确认采用后会更新清单台账中的对应字段，并写入审计记录；处理完留在这里，可以接着核实下一条。"}
                </p>
              </>
            ) : (
              <p className="empty">
                <BySide side="选择左侧一条记录开始核实。" stacked="点上面一条记录开始核实。" />
              </p>
            )}
          </div>
        </div>
      )}

      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}
      {apiOnline ? <ReviewAutoPanel stamp={openCount} onOpenOrder={onOpenOrder} onOpenMail={onOpenMail} /> : null}
    </section>
  );
}

function KnownOrders({ known, lead, onOpenOrder }: { known: NonNullable<ApiReviewItem["known"]>; lead: string; onOpenOrder?: (info: { orderId: string; packageId?: string }) => void }) {
  return (
    <span className="review-known">
      {lead}
      {known.map((k) => onOpenOrder
        ? <button key={k.orderId} type="button" className="od-link" onClick={() => onOpenOrder({ orderId: k.orderId, packageId: k.packageId })}>{k.name || "没有名字的单"}</button>
        : <span key={k.orderId}>{k.name || "没有名字的单"}</span>)}
    </span>
  );
}
