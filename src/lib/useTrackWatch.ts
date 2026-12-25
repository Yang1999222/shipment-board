import { useSyncExternalStore } from "react";
import type { Shipment } from "../types.ts";
import { trackWatchReportFor, type TrackWatchReport } from "./trackWatchBoard.ts";

/**
 * 停更的钟：侧栏的停更数和物流动态检测共用，整分钟一起走，两边的数同一刻变。
 * 各用各的 useNow 会差出几十秒。
 */
const MINUTE = 60_000;
const minuteNow = () => Math.floor(Date.now() / MINUTE) * MINUTE;

const listeners = new Set<() => void>();
let timer: number | undefined;

function arm() {
  timer = window.setTimeout(
    () => {
      arm();
      for (const f of listeners) f();
    },
    MINUTE - (Date.now() % MINUTE) + 20,
  );
}

function subscribe(f: () => void): () => void {
  listeners.add(f);
  if (listeners.size === 1) arm();
  return () => {
    listeners.delete(f);
    if (!listeners.size) window.clearTimeout(timer);
  };
}

/** 物流动态检测的整份结果，每分钟重算。 */
export function useTrackWatchReport(shipments: Shipment[]): TrackWatchReport {
  return trackWatchReportFor(shipments, useSyncExternalStore(subscribe, minuteNow, minuteNow));
}

/** 侧栏的停更数：数变了才重画，不会每分钟把整个看板画一遍。 */
export function useStaleCount(shipments: Shipment[]): number {
  const count = () => trackWatchReportFor(shipments, minuteNow()).counts.stale;
  return useSyncExternalStore(subscribe, count, count);
}
