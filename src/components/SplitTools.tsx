import { useMemo, useState } from "react";
import { splitPackage } from "../lib/boxesApi.ts";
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

/** 拆箱（1→M）。合箱 v3 起在转运仓库、我的转运。 */
export function SplitTools({
  apiOnline,
  orders = [],
  onChanged,
}: {
  apiOnline: boolean;
  orders?: ApiOrder[];
  onChanged?: () => void | Promise<void>;
}) {
  const [parentId, setParentId] = useState("");
  const [partTracks, setPartTracks] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const packageOptions = useMemo(
    () => packagesFromOrders(orders),
    [orders],
  );

  if (!apiOnline) return null;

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
      const result = await splitPackage({
        parentPackageId: parentId.trim(),
        parts: tracks.map((trackingNo) => ({
          trackingNo,
          stage: "in_transit",
        })),
      });
      setMsg(`拆箱成功 · ${result.outboundPackageIds.length} 件`);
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
    <section className="audit-bar" aria-label="拆箱工具">
      <p>拆箱：一个包裹分成几个寄出。合箱在「转运仓库」或「我的转运」里勾选包裹。</p>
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
      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}
    </section>
  );
}
