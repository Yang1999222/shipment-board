import { useQuery } from "@tanstack/react-query";
import { staleText } from "../../shared/domain/packageLight.ts";
import { etaCountdown, mdTime, toMs, weekdayOfDay } from "../lib/detailTimes.ts";
import { arrivalLabel } from "../lib/arrivalKind.ts";
import { fetchPackageTrackMeta } from "../lib/ordersApi.ts";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import { shipmentStaleHours } from "../lib/shipmentLight.ts";
import type { Shipment } from "../types.ts";
import { dayInYear } from "../lib/shanghaiTime.ts";

type Cell = {
  id: string;
  label: string;
  value: string;
  sub: string;
  tone?: "red" | "amber" | "accent";
  tag?: string;
  title?: string;
};

/**
 * v2.40.0 运单详情头部「时间概览」5 格（Stitch v1.7.1 `78.md`）：
 * 下单（没有下单日期的写录入）/ 首条轨迹 / 最后轨迹 / 最近同步 / 预计送达，大字 MM-DD HH:mm，小字相对时间，
 * 最后轨迹停更时变红（和状态灯同一个判断，已入仓的不算），手动设定的预计送达标「手动」。全部北京时间。
 * 最近同步、最后轨迹以包裹的查件记录为准（取不到时用列表里的 eventAt）。
 */
export function DetailTimeOverview({
  shipment,
  firstEventAt,
  providerHint,
  nowMs,
}: {
  shipment: Shipment;
  /** 时间线里最早一条的时间 */
  firstEventAt: string | null;
  providerHint?: string | null;
  nowMs: number;
}) {
  const packageId = shipment.serverPackageId || "";
  // 和焦点卡共用一份；同步完、来了新轨迹时详情页会叫它重读
  const meta = useQuery({ queryKey: ["track-meta", packageId], queryFn: () => fetchPackageTrackMeta(packageId), enabled: shipment.source === "server" && Boolean(packageId), staleTime: 30_000 });
  const trackedAt = meta.data?.lastTrackedAt || null;
  // 用运单自己的，和标题的灯是同一个时间
  const lastEventAt = shipment.eventAt || null;
  const quietH = shipmentStaleHours(shipment, nowMs);
  const eta = arrivalLabel(shipment, nowMs);
  const etaDay = eta?.day ?? "";
  const etaManual = Boolean(shipment.fieldLocks?.expectedDeliveryDate?.locked);
  const rel = (iso: string | null) => (toMs(iso) === null ? "" : formatRelativeZh(iso, nowMs));

  const cells: Cell[] = [
    shipment.orderedAt || !shipment.recordedAt
      ? { id: "ordered", label: "下单", value: mdTime(shipment.orderedAt) || "—", sub: rel(shipment.orderedAt) || "没有下单时间" }
      : { id: "ordered", label: "录入", value: mdTime(shipment.recordedAt) || "—", sub: "没有下单日期" },
    { id: "first", label: "首条轨迹", value: mdTime(firstEventAt) || "—", sub: rel(firstEventAt) || "还没有轨迹" },
    {
      id: "last",
      label: "最后轨迹",
      value: mdTime(lastEventAt) || "—",
      sub: quietH != null ? staleText(quietH) : rel(lastEventAt) || "还没有轨迹",
      tone: quietH != null ? "red" : undefined,
    },
    {
      id: "synced",
      label: "最近同步",
      value: mdTime(trackedAt) || "—",
      sub: trackedAt ? `${rel(trackedAt)}${providerHint ? ` · ${providerHint}` : ""}` : "还没有自动查过这票",
    },
    {
      id: "eta",
      label: eta ? (eta.overdue ? eta.name.replace("预计", "原定") : eta.name) : "预计送达",
      value: etaDay ? `${dayInYear(etaDay, nowMs)} ${weekdayOfDay(etaDay)}` : "暂无",
      sub: etaDay ? etaCountdown(etaDay, nowMs) : "到「预计送达」卡片里设",
      tone: eta?.overdue ? "amber" : etaDay ? "accent" : undefined,
      tag: etaDay && etaManual ? "手动" : undefined,
    },
  ];

  return (
    <section className="detail-times" aria-labelledby="detail-times-h">
      <header className="detail-times-head">
        <h4 id="detail-times-h">时间概览</h4>
        <span>北京时间</span>
      </header>
      <dl className="detail-times-grid">
        {cells.map((c) => (
          <div key={c.id} className="detail-times-cell" data-cell={c.id} data-tone={c.tone}>
            <dt>
              {c.label}
              {c.tag ? <span className="detail-times-tag">{c.tag}</span> : null}
            </dt>
            <dd>
              <span className="detail-times-value tabular-nums">{c.value}</span>
              <span className="detail-times-sub">{c.sub}</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
