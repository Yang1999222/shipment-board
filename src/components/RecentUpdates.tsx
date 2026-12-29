import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchMainThumbs, imageUrl, MAIN_THUMBS_KEY, thumbOf } from "../lib/imagesApi.ts";
import type { BoardViewId } from "../lib/boardNav.ts";
import {
  formatEventClock,
  groupRecentUpdatesByDay,
  recentUpdateItem,
  recentUpdateTailTag,
  type RecentUpdateItem,
} from "../lib/recentUpdates.ts";
import { shipmentLight } from "../lib/shipmentLight.ts";
import { useNow } from "../lib/useNow.ts";
import { StatusLight } from "./StatusLight.tsx";
import { newerMail, useMailRefs } from "../lib/mailRefs.ts";
import { MailLinks } from "./MailLinks.tsx";
import { TrackZh } from "./TrackZh.tsx";

function iconTone(item: RecentUpdateItem, stale: boolean): "accent" | "amber" | "red" | "muted" {
  if (stale) return "red";
  if (item.cta.label === "查看检测") return "amber";
  if (item.cta.label === "查看运单" || item.cta.label === "去核实") return "accent";
  return "muted";
}

type IconKind = "doc" | "clock" | "sheet" | "box" | "truck";

function iconKind(item: RecentUpdateItem): IconKind {
  switch (item.cta.label) {
    case "查看检测":
      return "clock";
    case "去核实":
      return "sheet";
    case "查看清单":
      return (item.title || "").includes("派送") ? "truck" : "box";
    default:
      return "doc";
  }
}

function RecentEventIcon({
  kind,
  tone,
  thumbId,
}: {
  kind: IconKind;
  tone: ReturnType<typeof iconTone>;
  /** v2.67.0 有商品主图就显示主图，类型图标缩成右下角的小角标。 */
  thumbId?: string;
}) {
  const paths: Record<IconKind, string> = {
    doc: "M8 3h6l4 4v14H8V3zm6 0v4h4",
    clock: "M12 7v5l3 2",
    sheet: "M6 4h10v16H6V4zm2 4h6M8 12h6M8 16h4",
    box: "M4 8l8-4 8 4v10l-8 4-8-4V8zm8 4v10",
    truck: "M3 14h11v6H3v-6zm11 2h3l2 3v3h-5v-6z",
  };
  const svgSize = thumbId ? 12 : 18;
  const glyph = (
    <span className="recent-event-icon" data-tone={tone} data-badge={thumbId ? "true" : undefined} aria-hidden="true">
      <svg viewBox="0 0 24 24" width={svgSize} height={svgSize} fill="none" stroke="currentColor" strokeWidth="1.75">
        {kind === "clock" ? (
          <>
            <circle cx="12" cy="12" r="8" />
            <path d={paths.clock} strokeLinecap="round" />
          </>
        ) : (
          <path d={paths[kind]} strokeLinecap="round" strokeLinejoin="round" />
        )}
      </svg>
    </span>
  );
  if (!thumbId) return glyph;
  return (
    <span className="recent-event-thumb" aria-hidden="true">
      <img src={imageUrl(thumbId, "thumb")} alt="" loading="lazy" decoding="async" />
      {glyph}
    </span>
  );
}

function ctaVariant(label: RecentUpdateItem["cta"]["label"]): "accent" | "solid" | "default" {
  if (label === "去核实") return "solid";
  if (label === "查看运单" || label === "查看检测") return "accent";
  return "default";
}

export function RecentUpdates({
  items,
  apiOnline = false,
  onSelect,
  onOpenView,
}: {
  items: RecentUpdateItem[];
  /** v2.67.0 服务在线时取商品主图。 */
  apiOnline?: boolean;
  onSelect?: (pageId: string) => void;
  onOpenView?: (view: BoardViewId) => void;
}) {
  const nowMs = useNow();
  const groups = useMemo(
    () => groupRecentUpdatesByDay(items.map((i) => recentUpdateItem(i.shipment, nowMs)), nowMs),
    [items, nowMs],
  );
  // 商品主图（v2.67.0）：和首页看板、我的转运同一个接口、同一份缓存。
  const orderIds = useMemo(
    () => [...new Set(items.map((i) => i.serverOrderId).filter((x): x is string => Boolean(x)))].sort(),
    [items],
  );
  const thumbs = useQuery({
    queryKey: [...MAIN_THUMBS_KEY, orderIds.join(",")],
    queryFn: () => fetchMainThumbs(orderIds),
    enabled: apiOnline && orderIds.length > 0,
    staleTime: 60_000,
  });
  const { orders: mailsOf } = useMailRefs({ orders: orderIds }, apiOnline);

  return (
    <section className="section recent-section recent-stitch" aria-labelledby="recent-heading">
      <h2 id="recent-heading" className="visually-hidden">
        最近更新
      </h2>
      {items.length === 0 ? (
        <p className="empty">还没有可展示的动态。</p>
      ) : (
        <div className="recent-stitch-stack">
          {groups.map((group) => (
            <section
              key={group.key}
              className="recent-day"
              aria-label={`${group.label}的更新`}
            >
              <header className="recent-day-head">
                <h3 className="recent-day-title">{group.label}</h3>
                <span className="recent-day-count tabular-nums">
                  {group.items.length} 条变更记录
                </span>
              </header>
              <div className="recent-day-card">
                {group.items.map((item) => {
                  const tail = recentUpdateTailTag(item);
                  const light = shipmentLight(item.shipment, nowMs);
                  const stale = light.staleHours != null;
                  const tone = iconTone(item, stale);
                  const subtitle = [item.name, item.platform].filter(Boolean).join(" · ");
                  return (
                    <article key={item.pageId} className="recent-event" data-tone={tone}>
                      <div className="recent-event-main">
                        <span className="recent-event-lead">
                          <StatusLight light={light} />
                          <RecentEventIcon
                            kind={iconKind(item)}
                            tone={tone}
                            thumbId={thumbOf(item.shipment, thumbs.data)}
                          />
                        </span>
                        <div className="recent-event-body">
                          <div className="recent-event-title-row">
                            <h4 className="recent-event-title">
                              {item.title || item.latest}
                            </h4>
                            {tail ? (
                              <span className="recent-event-tag tabular-nums">
                                {tail}
                              </span>
                            ) : null}
                            {item.trackingNo && item.cta.label === "查看运单" ? (
                              <button
                                type="button"
                                className="recent-event-track mono tabular-nums"
                                onClick={() => onSelect?.(item.pageId)}
                              >
                                {item.trackingNo}
                              </button>
                            ) : item.trackingNo ? (
                              <span className="recent-event-track mono tabular-nums">
                                {item.trackingNo}
                              </span>
                            ) : null}
                          </div>
                          <TrackZh text={item.title || item.latest} />
                          <p className="recent-event-copy">
                            <span className="recent-event-state" data-stale={stale || undefined}>
                              {light.text}
                            </span>
                            {subtitle ? ` · ${subtitle}` : null}
                          </p>
                          <MailLinks mail={newerMail(mailsOf[item.serverOrderId ?? ""], item.eventAt)} />
                        </div>
                      </div>
                      <div className="recent-event-aside">
                        <span className="recent-event-clock mono tabular-nums">
                          {formatEventClock(item.eventAt)}
                        </span>
                        <button
                          type="button"
                          className="recent-event-cta"
                          data-variant={ctaVariant(item.cta.label)}
                          onClick={() => {
                            if (item.cta.kind === "shipment") {
                              onSelect?.(item.pageId);
                              return;
                            }
                            onOpenView?.(item.cta.view);
                          }}
                        >
                          {item.cta.label}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}