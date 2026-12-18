import { useMemo } from "react";
import { countLedgerFilters } from "../lib/ledgerFilters.ts";
import type { FilterKey, Shipment } from "../types.ts";

/** Stitch ledger chips (_6): labels + semantics in ledgerFilters.ts. */
const OPTIONS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "全部订单" },
  { key: "active", label: "清关与派送" },
  { key: "watch", label: "刚核实更新" },
  { key: "done", label: "已完成" },
];

export function FilterBar({
  value,
  onChange,
  shipments,
}: {
  value: FilterKey;
  onChange: (key: FilterKey) => void;
  shipments: Shipment[];
}) {
  const counts = useMemo(() => countLedgerFilters(shipments), [shipments]);
  return (
    <div className="filters" role="group" aria-label="按状态筛选">
      {OPTIONS.map((option) => {
        const count = counts[option.key] || 0;
        return (
          <button
            key={option.key}
            type="button"
            aria-pressed={value === option.key}
            onClick={() => onChange(option.key)}
          >
            <span>
              {option.label} {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}
