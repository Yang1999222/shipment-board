import { orderMoney } from "../lib/ticketTitle.ts";
import type { CSSProperties, ReactNode } from "react";
import {
  carrierOfficialUrl,
  seventeenTrackUrl,
} from "../lib/tracking.ts";
import { arrivalLabel } from "../lib/arrivalKind.ts";
import type { Shipment, StepState } from "../types.ts";
import { StatusPill } from "./StatusPill.tsx";

const STEP_LABEL: Record<StepState, string> = {
  done: "完成",
  current: "当前",
  pending: "待进行",
};

function Fact({
  label,
  value,
}: {
  label: string;
  value: string | null | undefined;
}) {
  if (!value) return null;
  return (
    <div className="fact">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export function ShipmentDetail({
  shipment,
  localPanel,
}: {
  shipment: Shipment;
  localPanel?: ReactNode;
}) {
  const barStyle = { "--pct": `${shipment.pct}%` } as CSSProperties;
  const anchor = shipment.pageId || shipment.id;
  const isServer = shipment.source === "server";
  const trackNo = shipment.trackingNo;
  const official = trackNo
    ? carrierOfficialUrl(trackNo, shipment.carrierName ?? shipment.carrier)
    : null;
  const aggregate = trackNo ? seventeenTrackUrl(trackNo) : null;

  return (
    <article
      className="detail"
      id={`shipment-${anchor}`}
      data-tone={shipment.tone}
      data-source={shipment.source || "notion"}
    >
      <div className="detail-top">
        <div className="detail-id">
          <h3>{shipment.name}</h3>
          {isServer ? <p className="local-badge">服务端</p> : null}
          {isServer && shipment.serverPackageId ? (
            <p className="field-hint">
              包裹 ID：
              <code title={shipment.serverPackageId}>
                {shipment.serverPackageId}
              </code>
              {" · "}
              <button
                type="button"
                className="btn-complete"
                onClick={() => {
                  void navigator.clipboard?.writeText(
                    shipment.serverPackageId || "",
                  );
                }}
              >
                复制
              </button>
            </p>
          ) : null}
          {isServer && (shipment.orderId || shipment.serverOrderId) ? (
            <p className="field-hint">
              订单号：
              <code title={shipment.orderId || shipment.serverOrderId}>
                {shipment.orderId || "（无外部订单号）"}
              </code>
              {shipment.orderId ? (
                <>
                  {" · "}
                  <button
                    type="button"
                    className="btn-complete"
                    onClick={() => {
                      void navigator.clipboard?.writeText(shipment.orderId);
                    }}
                  >
                    复制
                  </button>
                </>
              ) : null}
            </p>
          ) : null}
          {shipment.item ? (
            <p className="item" title={shipment.item}>
              {shipment.item}
            </p>
          ) : null}
        </div>
        <div className="detail-status">
          <p className="pct">
            <span className="pct-num">{shipment.pct}</span>
            <span className="pct-unit">%</span>
          </p>
          <StatusPill status={shipment.status} tone={shipment.tone} />
        </div>
      </div>

      <div
        className="track"
        role="progressbar"
        aria-valuenow={shipment.pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${shipment.name}估算进度`}
        style={barStyle}
      >
        <div className="fill" />
      </div>
      <p className="track-note">按订单状态估算</p>

      {localPanel}

      <dl className="facts">
        <Fact label="平台" value={shipment.platform} />
        <Fact label="订单号" value={shipment.orderId || "—"} />
        <Fact label="运单" value={shipment.trackingNo || shipment.carrier} />
        <Fact label="承运商" value={(shipment.carrierName ?? shipment.carrier) || "—"} />
        <Fact
          label="金额"
          value={orderMoney(shipment, shipment.amountCny ? `${shipment.amount} ${shipment.amountCny}` : shipment.amount)}
        />
        <Fact label={arrivalLabel(shipment)?.name ?? "预计"} value={arrivalLabel(shipment)?.overdue ? arrivalLabel(shipment)!.text : shipment.eta} />
        <Fact label="最后物流轨迹（时间）" value={shipment.eventAt || "—"} />
        <Fact label="最近事件摘要" value={shipment.latest} />
      </dl>

      {(shipment.note ||
        shipment.item ||
        (shipment.products && shipment.products.length)) ? (
        <div className="note-block">
          <h4>备注</h4>
          {(shipment.products?.length
            ? shipment.products
            : shipment.item
              ? [shipment.item]
              : []
          ).map((p) => (
            <p className="item product-full" title={p} key={p}>
              产品：{p}
            </p>
          ))}
          {shipment.note ? (
            <pre className="note">{shipment.note}</pre>
          ) : null}
        </div>
      ) : null}

      <div className="steps-block">
        <h4>物流动态</h4>
        {shipment.steps.length === 0 ? (
          <p className="empty">暂无轨迹节点。</p>
        ) : (
          <ol className="steps">
            {shipment.steps.map((step, index) => (
              <li
                key={`${step.title}-${index}`}
                className="step"
                data-state={step.state}
              >
                <span className="step-mark" aria-hidden="true">
                  {step.state === "done" ? (
                    <svg viewBox="0 0 16 16">
                      <path
                        d="M3.2 8.3 6.4 11.4 12.8 4.6"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  ) : null}
                </span>
                <div className="step-body">
                  <p className="step-title">{step.title}</p>
                  {step.detail ? (
                    <p className="step-detail">{step.detail}</p>
                  ) : null}
                </div>
                <span className="step-state">{STEP_LABEL[step.state]}</span>
              </li>
            ))}
          </ol>
        )}
        {shipment.stepsNote ? (
          <p className="steps-note">{shipment.stepsNote}</p>
        ) : null}
      </div>

      <div className="detail-links">
        {official ? (
          <a href={official} target="_blank" rel="noreferrer">
            承运商官网轨迹
          </a>
        ) : null}
        {aggregate ? (
          <a href={aggregate} target="_blank" rel="noreferrer">
            17TRACK 查询
          </a>
        ) : null}
        {shipment.notionUrl ? (
          <a href={shipment.notionUrl} target="_blank" rel="noreferrer">
            在 Notion 打开
          </a>
        ) : null}
        {shipment.mailUrl ? (
          <a href={shipment.mailUrl} target="_blank" rel="noreferrer">
            原邮件 / 链接
          </a>
        ) : null}
      </div>
    </article>
  );
}
