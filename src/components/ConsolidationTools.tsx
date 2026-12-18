import { useMemo, useState } from "react";
import {
  createServerConsolidation,
  createServerSplit,
} from "../lib/consolidationsApi.ts";
import type { ApiOrder } from "../lib/ordersApi.ts";
import { SearchPick } from "./SearchPick.tsx";

export type PackageOption = {
  id: string;
  label: string;
  stage: string;
};

function packagesFromOrders(orders: ApiOrder[]): PackageOption[] {
  const out: PackageOption[] = [];
  for (const o of orders) {
    for (const p of o.packages || []) {
      if (!p.id || p.id.endsWith("-none")) continue;
      const no = p.trackingNo || "无单号";
      out.push({
        id: p.id,
        label: `${o.platform} · ${o.orderNo || o.id.slice(0, 8)} · ${no} · ${p.stage}`,
        stage: p.stage,
      });
    }
  }
  return out;
}

/**
 * Compact T09 tools: 合箱 (N→1) and 拆箱 (1→M) via package pickers.
 */
export function ConsolidationTools({
  apiOnline,
  orders = [],
  onChanged,
}: {
  apiOnline: boolean;
  orders?: ApiOrder[];
  onChanged?: () => void | Promise<void>;
}) {
  const [mode, setMode] = useState<"merge" | "split">("merge");
  const [selectedInbound, setSelectedInbound] = useState<string[]>([]);
  const [outTrack, setOutTrack] = useState("");
  const [outCarrier, setOutCarrier] = useState("");
  const [parentId, setParentId] = useState("");
  const [partTracks, setPartTracks] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const packageOptions = useMemo(
    () => packagesFromOrders(orders),
    [orders],
  );

  if (!apiOnline) return null;

  async function runMerge() {
    setBusy(true);
    setMsg("");
    try {
      const ids = selectedInbound;
      if (ids.length < 2) {
        setMsg("合箱请至少勾选两个入库包裹");
        return;
      }
      const result = await createServerConsolidation({
        inboundPackageIds: ids,
        outbound: {
          carrier: outCarrier.trim() || undefined,
          trackingNo: outTrack.trim() || undefined,
          stage: "in_transit",
        },
      });
      if (!result.ok) {
        setMsg(result.message || "合箱失败");
        return;
      }
      setMsg(
        `合箱成功 · ${result.consolidationId?.slice(0, 8)}… · 出库 ${result.outboundPackageId?.slice(0, 8)}…`,
      );
      setSelectedInbound([]);
      setOutTrack("");
      await onChanged?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function runSplit() {
    setBusy(true);
    setMsg("");
    try {
      const tracks = partTracks
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (tracks.length < 2) {
        setMsg("拆箱至少填两个出库运单号（换行或逗号分隔）");
        return;
      }
      const result = await createServerSplit({
        parentPackageId: parentId.trim(),
        parts: tracks.map((trackingNo) => ({
          trackingNo,
          stage: "in_transit",
        })),
      });
      if (!result.ok) {
        setMsg(result.message || "拆箱失败");
        return;
      }
      setMsg(
        `拆箱成功 · ${result.consolidationId?.slice(0, 8)}… · ${result.outboundPackageIds?.length || 0} 件`,
      );
      setParentId("");
      setPartTracks("");
      await onChanged?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="audit-bar" aria-label="合箱拆箱工具">
      <p>
        合箱 / 拆箱（T09）
        <button
          type="button"
          className="btn-complete"
          style={{ marginLeft: "0.75rem" }}
          disabled={busy || mode === "merge"}
          onClick={() => setMode("merge")}
        >
          合箱
        </button>
        <button
          type="button"
          className="btn-complete"
          style={{ marginLeft: "0.35rem" }}
          disabled={busy || mode === "split"}
          onClick={() => setMode("split")}
        >
          拆箱
        </button>
      </p>
      {mode === "merge" ? (
        <div className="fulfillment-confirm">
          <SearchPick
            label="入库包裹（选 ≥2）"
            options={packageOptions}
            selected={selectedInbound}
            onChange={setSelectedInbound}
            multiple
            disabled={busy}
          />
          <label>
            出库承运
            <input
              value={outCarrier}
              onChange={(e) => setOutCarrier(e.target.value)}
              disabled={busy}
            />
          </label>
          <label>
            出库运单
            <input
              value={outTrack}
              onChange={(e) => setOutTrack(e.target.value)}
              disabled={busy}
            />
          </label>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || selectedInbound.length < 2}
            onClick={() => void runMerge()}
          >
            {busy ? "提交中…" : "创建合箱"}
          </button>
        </div>
      ) : (
        <div className="fulfillment-confirm">
          <SearchPick
            label="母包裹"
            options={packageOptions}
            selected={parentId ? [parentId] : []}
            onChange={(ids) => setParentId(ids[0] ?? "")}
            disabled={busy}
          />
          <label>
            出库运单号（每行或逗号，至少两个）
            <textarea
              value={partTracks}
              onChange={(e) => setPartTracks(e.target.value)}
              rows={3}
              disabled={busy}
            />
          </label>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || !parentId.trim()}
            onClick={() => void runSplit()}
          >
            {busy ? "提交中…" : "创建拆箱"}
          </button>
        </div>
      )}
      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}
    </section>
  );
}
