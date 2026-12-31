import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { etaKey } from "../lib/etaApi.ts";
import { FORWARDING_KEY, fetchForwarding, routeFor, saveRoute } from "../lib/forwardingApi.ts";
import { PARCELS_KEY } from "../lib/parcelsApi.ts";
import { ROUTE_HOW_LABEL, type PackageRoute } from "../../shared/domain/packageRoute.ts";
import type { Shipment } from "../types.ts";

/** 运单详情 · 收发路线里的「到货方式」：显示直邮 / 转运和判断来源，可手动改。 */
export function DetailRoutePicker({ shipment }: { shipment: Shipment }) {
  const packageId = shipment.serverPackageId || "";
  const qc = useQueryClient();
  const q = useQuery({ queryKey: FORWARDING_KEY, queryFn: fetchForwarding, enabled: Boolean(packageId), staleTime: 30_000 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const view = routeFor(shipment, q.data);

  async function pick(route: PackageRoute | null) {
    setBusy(true);
    setError("");
    const r = await saveRoute(packageId, route);
    // 直邮、转运换了，邮件里的日期说的就不是同一头，预计送达也要重读
    if (r.ok) await Promise.all([qc.invalidateQueries({ queryKey: FORWARDING_KEY }), qc.invalidateQueries({ queryKey: etaKey(packageId) }), qc.invalidateQueries({ queryKey: PARCELS_KEY })]);
    else setError(r.message || "保存失败");
    setBusy(false);
  }

  return (
    <div>
      <dt>到货方式</dt>
      <dd>
        {view ? (
          <span className="detail-route-pick">
            <span className="wh-seg" role="group" aria-label="到货方式">
              {(["direct", "forwarding"] as const).map((r) => (
                <button key={r} type="button" aria-pressed={view.route === r} disabled={busy} onClick={() => void pick(r)}>
                  {r === "direct" ? "直邮" : "转运"}
                </button>
              ))}
            </span>
            <span className="detail-wh-auto">{ROUTE_HOW_LABEL[view.how]}</span>
            {view.how === "manual" ? (
              <button type="button" className="detail-wh-link" disabled={busy} onClick={() => void pick(null)}>
                改回自动
              </button>
            ) : null}
          </span>
        ) : q.isError ? (
          "没读到，稍后再试"
        ) : (
          "—"
        )}
        {error ? (
          <p className="detail-wh-msg" role="status" data-tone="error">
            {error}
          </p>
        ) : null}
      </dd>
    </div>
  );
}
