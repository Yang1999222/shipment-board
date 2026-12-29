import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { CopyButton } from "./CopyButton.tsx";
import { INBOUND_KEY, fetchInbound, type PackageInbound } from "../lib/forwardingApi.ts";
import { MAIN_THUMBS_KEY, fetchMainThumbs, imageUrl, thumbOf, type MainThumbs } from "../lib/imagesApi.ts";
import { orderMoney } from "../lib/ticketTitle.ts";
import { fetchServerOrderDetail } from "../lib/ordersApi.ts";
import {
  MINI_STEPS,
  cnyText,
  cnyTotal,
  freeDaysLeft,
  inboundDayLabel,
  miniStepIndex,
  renderInboundNote,
  shortTime,
  type Warehouse,
  type WarehouseBuckets,
  type WarehousePackage,
} from "../lib/warehousesApi.ts";
import { arrivalLabel } from "../lib/arrivalKind.ts";
import { shipmentLight } from "../lib/shipmentLight.ts";
import { StatusLight } from "./StatusLight.tsx";
import { FUTURE_GRACE_MS, type PackageLight } from "../../shared/domain/packageLight.ts";
import { useNow } from "../lib/useNow.ts";
import { TrackZh } from "./TrackZh.tsx";

/** 每组最多列几件，多的去我的转运看。 */
const GROUP_LIMIT = 20;

/**
 * v2.65.0 转运仓库右侧「在仓包裹明细」（Stitch 92.md）：来自我的转运，自动同步。
 * 已入仓 / 待入仓分两组（件数 + 约合人民币），已出库的只写一行票数。
 */
export function WarehousePackageList({
  w,
  buckets,
  onOpenShipment,
  onViewAll,
  onBox,
}: {
  w: Warehouse;
  buckets: WarehouseBuckets;
  onOpenShipment: (pageId: string) => void;
  onViewAll: () => void;
  /** v3 勾选已入仓的去合箱；没给就不能勾 */
  onBox?: (shipmentIds: string[]) => void;
}) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const pickedIds = buckets.inbound.filter((p) => picked.has(p.s.id)).map((p) => p.s.id);
  const shown = [...buckets.inbound.slice(0, GROUP_LIMIT), ...buckets.awaiting.slice(0, GROUP_LIMIT)];
  const orderIds = [...new Set(shown.map((p) => p.s.serverOrderId).filter((x): x is string => Boolean(x)))].sort();
  const thumbs = useQuery({
    queryKey: [...MAIN_THUMBS_KEY, orderIds],
    queryFn: () => fetchMainThumbs(orderIds),
    enabled: orderIds.length > 0,
    staleTime: 60_000,
  });
  const inboundIds = buckets.inbound
    .slice(0, GROUP_LIMIT)
    .map((p) => p.s.serverPackageId)
    .filter((x): x is string => Boolean(x))
    .sort();
  const inbound = useQuery({
    queryKey: [...INBOUND_KEY, inboundIds.join(",")],
    queryFn: () => fetchInbound(inboundIds),
    enabled: inboundIds.length > 0,
    staleTime: 60_000,
  });
  // 免费期按打开这页的时刻算（不跟着每次渲染变）
  const nowMs = useNow();
  const total = buckets.inbound.length + buckets.awaiting.length + buckets.departed.length;

  return (
    <div className="wh-pkgs">
      <div className="wh-note-head">
        <span>
          在仓包裹明细 <small className="wh-sync-tag">来自我的转运 · 自动同步</small>
        </span>
        {total ? (
          <button type="button" className="fwd-link" onClick={onViewAll}>
            在我的转运中查看全部 →
          </button>
        ) : null}
      </div>

      {!total ? (
        <p className="wh-pkgs-empty">还没有包裹，在我的转运添加包裹时选择此仓库即可同步。</p>
      ) : null}

      <Group
        title="已入仓"
        pkgs={buckets.inbound}
        w={w}
        thumbs={thumbs.data}
        inbound={inbound.data}
        nowMs={nowMs}
        onOpenShipment={onOpenShipment}
        onViewAll={onViewAll}
        picked={picked}
        onPick={
          onBox && buckets.inbound.length > 1
            ? (id, on) =>
                setPicked((prev) => {
                  const next = new Set(prev);
                  if (on) next.add(id);
                  else next.delete(id);
                  return next;
                })
            : undefined
        }
        action={
          onBox && buckets.inbound.length > 1 ? (
            <button type="button" className="btn-primary btn-sm" disabled={pickedIds.length < 2} title={pickedIds.length < 2 ? "勾选至少 2 票" : undefined} onClick={() => onBox(pickedIds)}>
              合箱{pickedIds.length ? `（${pickedIds.length} 票）` : ""}
            </button>
          ) : null
        }
      />
      <Group
        title="待入仓（已填单号，未到仓）"
        pkgs={buckets.awaiting}
        w={w}
        thumbs={thumbs.data}
        inbound={undefined}
        nowMs={nowMs}
        onOpenShipment={onOpenShipment}
        onViewAll={onViewAll}
      />

      {buckets.departed.length ? (
        <p className="wh-departed">
          另有 {buckets.departed.length} 票已出库国际运输中
          <span className="wh-dim"> · 这个仓关联共 {total} 票</span>
        </p>
      ) : null}
    </div>
  );
}

function Group({
  title,
  pkgs,
  w,
  thumbs,
  inbound,
  nowMs,
  onOpenShipment,
  onViewAll,
  picked,
  onPick,
  action,
}: {
  picked?: ReadonlySet<string>;
  onPick?: (id: string, on: boolean) => void;
  action?: ReactNode;
  title: string;
  nowMs: number;
  pkgs: WarehousePackage[];
  w: Warehouse;
  thumbs: MainThumbs | undefined;
  inbound: Record<string, PackageInbound> | undefined;
  onOpenShipment: (pageId: string) => void;
  onViewAll: () => void;
}) {
  if (!pkgs.length) return null;
  const sum = cnyTotal(pkgs);
  const more = pkgs.length - GROUP_LIMIT;
  return (
    <section className="wh-group" aria-label={title}>
      <h3 className="wh-group-head">
        {title} <span>{pkgs.length} 件</span>
        {sum ? (
          <span className="wh-group-sum" title={sum.known < sum.count ? `${sum.count - sum.known} 单没有金额，没算进去` : undefined}>
            {" · 合计约 "}
            {cnyText(sum.total)}
            {sum.known < sum.count ? "+" : ""}
          </span>
        ) : null}
        {action}
      </h3>
      {pkgs.slice(0, GROUP_LIMIT).map((p) => (
        <PackageRow
          key={p.s.id}
          p={p}
          w={w}
          thumbId={thumbOf(p.s, thumbs)}
          inbound={p.s.serverPackageId ? inbound?.[p.s.serverPackageId] : undefined}
          nowMs={nowMs}
          onOpenShipment={onOpenShipment}
          picked={picked?.has(p.s.id)}
          onPick={onPick ? (on) => onPick(p.s.id, on) : undefined}
        />
      ))}
      {more > 0 ? (
        <button type="button" className="fwd-link wh-group-more" onClick={onViewAll}>
          还有 {more} 件，去我的转运看 →
        </button>
      ) : null}
    </section>
  );
}

function PackageRow({
  p,
  w,
  thumbId,
  inbound,
  nowMs,
  onOpenShipment,
  picked,
  onPick,
}: {
  picked?: boolean;
  onPick?: (on: boolean) => void;
  p: WarehousePackage;
  nowMs: number;
  w: Warehouse;
  thumbId: string | undefined;
  inbound: PackageInbound | undefined;
  onOpenShipment: (pageId: string) => void;
}) {
  const { s, stage } = p;
  const light = shipmentLight(s, nowMs);
  const [open, setOpen] = useState(false);
  const name = s.item || s.name || "（未命名商品）";
  const hasEvents = Boolean(s.eventAt);
  const step = miniStepIndex(stage, hasEvents);
  const qty = s.expectedItemUnits && s.expectedItemUnits > 1 ? s.expectedItemUnits : null;
  // 外币单写「原币 · 约 CNY …」；人民币单只写金额
  const cny = s.amountCny && typeof s.amountCnyValue === "number" ? `约 ${cnyText(s.amountCnyValue)}` : "";
  const amount = orderMoney(s, [s.amount, cny].filter(Boolean).join(" · "));
  const left = stage === "at_warehouse" ? freeDaysLeft(w.freeDays, inbound?.inboundAt, nowMs) : null;

  let dateText = "";
  let freeText = "";
  let freeTone: "warn" | "over" | undefined;
  if (stage === "at_warehouse") {
    dateText = inbound?.inboundAt ? `入仓 ${inboundDayLabel(inbound.inboundAt)}` : "入仓日期未知";
    if (left !== null) {
      freeText = left >= 0 ? `免费期剩 ${left} 天` : `已超期 ${-left} 天`;
      freeTone = left < 0 ? "over" : left <= 3 ? "warn" : undefined;
    }
  } else {
    const eta = arrivalLabel(s, nowMs);
    dateText = !eta || eta.name !== "预计到仓" ? "未到仓" : eta.overdue ? eta.text : `预计 ${shortTime(s.eta)} 到仓`;
    freeText = `入仓后起算 ${w.freeDays} 天免费期`;
  }

  return (
    <div className="wh-pkg wh-pkg-rich" data-stage={stage}>
      <div className="wh-pkg-top">
        {onPick ? <input type="checkbox" className="wh-pkg-pick" aria-label={`勾选 ${name} 去合箱`} checked={Boolean(picked)} onChange={(e) => onPick(e.target.checked)} /> : null}
        {thumbId ? (
          <img className="wh-pkg-thumb" src={imageUrl(thumbId, "thumb")} alt="" loading="lazy" />
        ) : (
          <span className="wh-pkg-thumb" aria-hidden="true">
            {[...name][0]}
          </span>
        )}
        <div className="wh-pkg-body">
          <div className="wh-pkg-line1">
            <strong title={name}>{name}</strong>
            {qty ? <span className="wh-dim">× {qty}</span> : null}
            <span className="pk-state">
              <StatusLight light={light} />
              <span className="wh-pkg-stage" data-stage={stage} data-stale={light.staleHours != null || undefined}>
                {light.text}
              </span>
            </span>
            <button type="button" className="fwd-link wh-pkg-open" onClick={() => onOpenShipment(s.pageId || s.id)}>
              查看物流
            </button>
          </div>
          <div className="wh-pkg-line2">
            {s.platform ? <span>{s.platform}</span> : null}
            <code>{s.trackingNo || "（没有单号）"}</code>
            {amount ? <span>{amount}</span> : null}
          </div>
          <div className="wh-pkg-line2">
            <span>{dateText}</span>
            <span className="wh-free" data-tone={freeTone}>
              {freeText}
            </span>
            <span className="wh-pkg-copy">
              <CopyButton text={renderInboundNote(w, s.trackingNo)} label="复制备注" />
            </span>
          </div>
        </div>
      </div>

      <ol className="wh-mini" aria-label={`物流进度：${MINI_STEPS[step]}`}>
        {MINI_STEPS.map((label, i) => (
          <li key={label} data-state={i < step ? "done" : i === step ? "current" : undefined}>
            {label}
          </li>
        ))}
      </ol>

      <div className="wh-pkg-latest">
        <span>
          {s.eventAt ? `${shortTime(s.eventAt)} · ${s.packageLatest || s.latest || "有新轨迹"}` : "还没有轨迹"}
        </span>
        {s.serverOrderId && s.serverPackageId && s.eventAt ? (
          <button type="button" className="fwd-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? "收起轨迹" : "展开轨迹"}
          </button>
        ) : null}
      </div>
      {open && s.serverOrderId && s.serverPackageId ? <RecentEvents orderId={s.serverOrderId} packageId={s.serverPackageId} light={light} trackingSince={s.trackingSince} nowMs={nowMs} /> : null}
    </div>
  );
}

/** 展开后才去取：这单的最近 3 条轨迹（时间 + 描述）。最新那条（服务端标的，只认现在这个单号的）前面是包裹的灯，别的是不动的灰点。 */
function RecentEvents({
  orderId,
  packageId,
  light,
  trackingSince,
  nowMs,
}: {
  orderId: string;
  packageId: string;
  light: PackageLight;
  trackingSince: string | null | undefined;
  nowMs: number;
}) {
  const q = useQuery({
    queryKey: ["order-detail", orderId],
    queryFn: () => fetchServerOrderDetail(orderId),
    staleTime: 30_000,
  });
  if (q.isLoading) return <p className="wh-events-msg">读取轨迹…</p>;
  if (q.error) return <p className="wh-events-msg form-msg-error">{(q.error as Error).message}</p>;
  // 最新那条放第一条：上一个单号有更晚的也不压在它上面；其余按时间
  const events = (q.data?.packageEvents?.find((e) => e.packageId === packageId)?.events || [])
    .filter((e) => e.summary || e.rawText)
    .sort((a, b) => Number(b.latest ?? false) - Number(a.latest ?? false) || Date.parse(b.occurredAt || "") - Date.parse(a.occurredAt || "") || 0)
    .slice(0, 3);
  if (!events.length) return <p className="wh-events-msg">还没有轨迹。</p>;
  const isFuture = (at: string | null | undefined) => Date.parse(at || "") > nowMs + FUTURE_GRACE_MS;
  // 换了单号还没查到：最新那条还是上一个单号的，灯不挂在它上面
  const current = events.findIndex((e) => e.latest && !(Date.parse(trackingSince || "") > Date.parse(e.occurredAt || "")));
  return (
    <ol className="wh-events">
      {events.map((e, i) => (
        <li key={e.id || i}>
          {i === current ? <StatusLight light={light} /> : <span className="wh-event-dot" data-future={isFuture(e.occurredAt) || undefined} aria-hidden="true" />}
          <time>{shortTime(e.occurredAt)}</time>
          <span>
            {e.summary || e.rawText}
            <TrackZh text={e.summary || e.rawText} />
          </span>
        </li>
      ))}
    </ol>
  );
}
