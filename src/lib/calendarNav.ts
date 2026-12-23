import { markFreshPage } from "./freshPage.ts";

/** v2.25.0：从全局搜索点日历事项 → 日历打开到那一天。 */
let pending: string | null = null;

export function presetCalendarDay(day: string) {
  pending = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
  if (pending) markFreshPage("calendar");
}

export function takeCalendarDay(): string | null {
  const d = pending;
  pending = null;
  return d;
}
