import type { Capital } from "../../../shared/contracts/stock.ts";
import { PLACE_LABEL, type StockPlace } from "../../../shared/domain/stock.ts";
import { yuan } from "./parts.tsx";

const PLACES: StockPlace[] = ["transit", "warehouse", "inhand"];

/** 占用资金：在途 / 在仓 / 在手三段的比例条，点一段看那一段的货。 */
export function CapitalBar({ capital, onPick }: { capital: Capital; onPick: (place: StockPlace) => void }) {
  const total = Number(capital.total);
  return (
    <div className="trade-capital">
      <div className="trade-capital-bar" aria-hidden="true">
        {PLACES.map((p) => (Number(capital[p]) > 0 ? <span key={p} data-place={p} style={{ flexGrow: Number(capital[p]) / total }} /> : null))}
      </div>
      <ul>
        {PLACES.map((p) => <li key={p}><button type="button" onClick={() => onPick(p)}><i data-place={p} aria-hidden="true" />{PLACE_LABEL[p]} <b>{yuan(capital[p])}</b></button></li>)}
      </ul>
    </div>
  );
}
