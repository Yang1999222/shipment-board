import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { BoxView } from "../../shared/domain/boxes.ts";
import { combineLights, packageLight } from "../../shared/domain/packageLight.ts";
import { addCost, BOXES_KEY, fetchBoxes, numberBox, removeCost, restoreCost, undoBox } from "../lib/boxesApi.ts";
import { costText } from "../lib/costText.ts";
import { FORWARDER_TABS } from "../lib/forwardingApi.ts";
import { checkTrackingNo, FOLLOWUP_CARRIERS } from "../lib/legsApi.ts";
import { canReceive } from "../lib/received.ts";
import { shipmentLight } from "../lib/shipmentLight.ts";
import { packageStageLabel } from "../lib/syncHealth.ts";
import { useNow } from "../lib/useNow.ts";
import { warehouseFor, type Warehouse } from "../lib/warehousesApi.ts";
import type { Shipment } from "../types.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { CostForm } from "./CostForm.tsx";
import { StatusLight } from "./StatusLight.tsx";
import { undoToast, type Notify } from "./Toast.tsx";
import { dayInYear, shanghaiMinute } from "../lib/shanghaiTime.ts";

/** 都签收了的箱子默认收起。 */
const isDone = (b: BoxView) => b.packages.every((p) => p.stage === "delivered" || p.stage === "cancelled");

/**
 * v3 合好的箱子：待填单号的在前。填单号 / 改单号 / 记转运费 / 拆开都在这里。
 * 我的转运列全部，转运仓库只列选中的那个仓。没有箱子时什么也不显示。
 */
export function BoxList({
  apiOnline,
  shipments,
  warehouses,
  warehouse,
  onChanged,
  notify,
  receiveBox,
}: {
  apiOnline: boolean;
  /** 商品名跟看板别处用同一个标题 */
  shipments: Shipment[];
  warehouses: Warehouse[] | undefined;
  /** 只看这个仓库的 */
  warehouse?: Warehouse;
  /** 单号变了：重读订单和转运信息 */
  onChanged: () => Promise<unknown> | void;
  notify?: Notify;
  /** 整箱到了：里面每一票一起标成已签收 */
  receiveBox?: (parcels: Shipment[]) => Promise<unknown>;
}) {
  const q = useQuery({ queryKey: BOXES_KEY, queryFn: fetchBoxes, enabled: apiOnline, staleTime: 30_000 });
  const [showDone, setShowDone] = useState(false);
  const byPackage = useMemo(() => new Map(shipments.map((s) => [s.serverPackageId, s])), [shipments]);
  const nowMs = useNow();
  const all = (q.data || []).filter((b) => !warehouse || warehouseFor(b.warehouse, warehouses)?.id === warehouse.id);
  const done = all.filter(isDone);
  const shown = showDone ? all : all.filter((b) => !isDone(b));
  if (q.error) return <p className="form-msg form-msg-error">读不到箱子：{(q.error as Error).message}</p>;
  if (!all.length) return null;
  return (
    <section className="box-list" aria-label="合好的箱子">
      <header className="box-list-head">
        <h2>
          合好的箱子 <span>{all.length - done.length} 箱在途</span>
        </h2>
        {done.length ? (
          <button type="button" className="fwd-link" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            {showDone ? "收起已签收的" : `已签收 ${done.length} 箱`}
          </button>
        ) : null}
      </header>
      {shown.map((b) => (
        <BoxCard key={b.id} b={b} byPackage={byPackage} nowMs={nowMs} warehouses={warehouses} onChanged={onChanged} notify={notify} receiveBox={receiveBox} />
      ))}
    </section>
  );
}

function BoxCard({
  b,
  byPackage,
  nowMs,
  warehouses,
  onChanged,
  notify,
  receiveBox,
}: {
  b: BoxView;
  byPackage: ReadonlyMap<string | undefined, Shipment>;
  nowMs: number;
  warehouses: Warehouse[] | undefined;
  onChanged: () => Promise<unknown> | void;
  notify?: Notify;
  receiveBox?: (parcels: Shipment[]) => Promise<unknown>;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<"number" | "cost" | "undo" | null>(null);
  const [busy, setBusy] = useState(false);
  const w = warehouseFor(b.warehouse, warehouses);
  const forwarder = FORWARDER_TABS.find((t) => t.id === b.forwarder)?.name;
  const packed = b.status === "packed";
  const delivered = b.packages.filter((p) => p.stage === "delivered").length;
  const titleOf = (p: BoxView["packages"][number]) => {
    const s = byPackage.get(p.id);
    return s?.item || s?.name || p.name;
  };
  // 一箱一盏灯，按最急的亮；箱内每票不放
  const light = combineLights(
    b.packages.map((p) => {
      const s = byPackage.get(p.id);
      return s ? shipmentLight(s, nowMs) : packageLight({ stage: p.stage, trackingNo: b.trackingNo, latest: null, lastEventAt: null }, nowMs);
    }),
  );

  // 发出去了的箱子才有「整箱已签收」；里面少了哪一件，到清单里单独撤销
  const parcels = packed ? [] : b.packages.flatMap((p) => byPackage.get(p.id) ?? []).filter(canReceive);

  async function runReceive() {
    setBusy(true);
    try {
      await receiveBox?.(parcels);
    } finally {
      setBusy(false);
    }
  }

  async function refresh(numberChanged: boolean) {
    await qc.invalidateQueries({ queryKey: BOXES_KEY });
    if (numberChanged) await onChanged();
  }

  async function runUndo() {
    setBusy(true);
    try {
      const r = await undoBox(b.id);
      notify?.(`已拆开，${r.packages} 票退回合箱前`);
      await refresh(true);
    } catch (e) {
      notify?.((e as Error).message, "error");
      setOpen(null);
    } finally {
      setBusy(false);
    }
  }

  const [dropping, setDropping] = useState("");
  async function dropCost(id: string) {
    if (dropping) return;
    setDropping(id);
    try {
      await removeCost(id);
      await refresh(false);
      notify?.("已删除这笔费用", "ok", ...undoToast(() => void putBack(id)));
    } catch (e) {
      notify?.((e as Error).message, "error");
    } finally {
      setDropping("");
    }
  }

  const putBack = (id: string) =>
    restoreCost(id)
      .then(() => refresh(false))
      .then(() => notify?.("已放回这笔费用"), (e: Error) => notify?.(e.message, "error"));

  return (
    <article className="box-card" data-packed={packed || undefined}>
      <div className="box-top">
        <strong>{[forwarder, w?.name || b.warehouse].filter(Boolean).join(" · ") || "没记仓库"}</strong>
        <span className="pk-state">
          <StatusLight light={light} speak={packed} />
          <span className="box-state" data-tone={packed ? "warn" : light.staleHours != null ? "danger" : "ok"}>
            {packed ? "待填单号" : light.text}
          </span>
        </span>
        <span className="box-date">{dayInYear(shanghaiMinute(Date.parse(b.createdAt)))} 合箱</span>
      </div>
      {b.trackingNo ? (
        <p className="box-no">
          <code>{b.trackingNo}</code> <CopyButton text={b.trackingNo} />
          {b.carrier ? <span>{b.carrier}</span> : null}
        </p>
      ) : null}
      <details className="box-pkgs">
        <summary>
          {b.packages.length} 票：{b.packages.map(titleOf).join("、")}
        </summary>
        <ul>
          {b.packages.map((p) => (
            <li key={p.id}>
              <span>{titleOf(p)}</span>
              <code>{p.inboundNo || "没有入仓单号"}</code>
              <span>{packageStageLabel(p.stage)}</span>
            </li>
          ))}
        </ul>
      </details>
      {b.note ? <p className="box-note">备注：{b.note}</p> : null}
      {b.costs.map((c) => (
        <p key={c.id} className="cost-row">
          <span>
            转运费 <b>{costText(c)}</b>
          </span>
          <small>{[c.paidDay, c.note].filter(Boolean).join(" · ")}</small>
          <button type="button" className="fwd-link" disabled={Boolean(dropping)} onClick={() => void dropCost(c.id)}>
            {dropping === c.id ? "正在删…" : "删除"}
          </button>
        </p>
      ))}

      {open === "number" ? (
        <NumberForm
          b={b}
          onCancel={() => setOpen(null)}
          onDone={async (no) => {
            setOpen(null);
            notify?.(`${b.packages.length} 票都换成 ${no}，开始按它查件`);
            await refresh(true);
          }}
        />
      ) : open === "cost" ? (
        <CostForm
          kinds={["forwarding_fee"]}
          currency={w?.rate?.currency || "CNY"}
          onCancel={() => setOpen(null)}
          onSubmit={async (body) => {
            await addCost("consolidations", b.id, body);
            setOpen(null);
            notify?.("已记下这笔转运费");
            await refresh(false);
          }}
        />
      ) : (
        <div className="box-actions">
          <button type="button" className={packed ? "btn-primary btn-sm" : "btn-ghost btn-sm"} onClick={() => setOpen("number")}>
            {packed ? "填单号" : "改单号"}
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen("cost")}>
            记转运费
          </button>
          {receiveBox && parcels.length ? (
            <button
              type="button"
              className="btn-complete btn-received"
              disabled={busy}
              aria-busy={busy || undefined}
              title={`这一箱到你手里了，点它：里面还没签收的 ${parcels.length} 个包裹一起标。点错了能撤销；少了哪一件，到「清单」里单独撤销那一件`}
              onClick={() => void runReceive()}
            >
              {busy ? <span className="btn-spinner" aria-hidden="true" /> : "整箱已签收"}
            </button>
          ) : null}
          {delivered ? null : (
            <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen("undo")}>
              拆开
            </button>
          )}
        </div>
      )}
      {open === "undo" ? (
        <ConfirmDialog
          title="拆开这一箱？"
          confirmLabel={busy ? "正在拆…" : "拆开"}
          onCancel={() => setOpen(null)}
          onConfirm={() => {
            if (!busy) void runUndo();
          }}
        >
          <p>
            {b.packages.length} 票退回合箱前的单号和状态。
            {b.costs.length ? `这一箱记的 ${b.costs.length} 笔转运费会一起删掉。` : ""}
          </p>
        </ConfirmDialog>
      ) : null}
    </article>
  );
}

function NumberForm({ b, onDone, onCancel }: { b: BoxView; onDone: (no: string) => Promise<void>; onCancel: () => void }) {
  const [no, setNo] = useState(b.trackingNo || "");
  const [carrier, setCarrier] = useState(b.carrier || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    const c = checkTrackingNo(no);
    if (c.error) {
      setError(c.error);
      return;
    }
    setBusy(true);
    setError("");
    try {
      // 换了单号、承运商没动：旧承运商多半不对，交给服务端按新单号认
      const kept = c.value !== b.trackingNo && carrier.trim() === (b.carrier || "") ? "" : carrier.trim();
      await numberBox(b.id, { trackingNo: c.value, carrier: kept });
      await onDone(c.value);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <form
      className="cost-form"
      aria-label="箱子的下一段单号"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <BoxNumberFields id={b.id} no={no} carrier={carrier} busy={busy} onNo={setNo} onCarrier={setCarrier} autoFocus />
      {error ? (
        <p className="form-msg form-msg-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="cost-form-actions">
        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="btn-primary btn-sm" disabled={busy || !no.trim()}>
          {busy ? "保存中…" : "保存"}
        </button>
      </div>
    </form>
  );
}

/** 单号 + 承运商两个输入框：合箱时和之后补填用同一份。 */
export function BoxNumberFields({
  id,
  no,
  carrier,
  busy,
  onNo,
  onCarrier,
  autoFocus,
}: {
  id: string;
  no: string;
  carrier: string;
  busy: boolean;
  onNo: (v: string) => void;
  onCarrier: (v: string) => void;
  autoFocus?: boolean;
}) {
  return (
    <>
      <label>
        <span>下一段单号</span>
        <input className="mono-track" autoFocus={autoFocus} value={no} maxLength={80} disabled={busy} placeholder="转运商给的单号" onChange={(e) => onNo(e.target.value)} />
      </label>
      <label>
        <span>承运商</span>
        <input list={`box-carriers-${id}`} value={carrier} maxLength={60} disabled={busy} placeholder="可不填，按单号识别" onChange={(e) => onCarrier(e.target.value)} />
        <datalist id={`box-carriers-${id}`}>
          {FOLLOWUP_CARRIERS.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </label>
    </>
  );
}
