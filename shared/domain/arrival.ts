/** 预计日期过了还没到：不再当成正常的预计日期，写清原来定的是哪天、过了几天。 */
import { dayDiff } from "./stock.ts";

/** 过了几天；没过、没有日期是 0。day、today 都是 YYYY-MM-DD。 */
export function overdueDays(day: string | null | undefined, today: string): number {
  return day ? Math.max(0, dayDiff(day.slice(0, 10), today)) : 0;
}

/** 「原定 12月10日，已过 3 天」；按以往天数估的不是谁定的，写「原估」。 */
export function overdueText(day: string, days: number, estimated = false): string {
  return `${estimated ? "原估" : "原定"} ${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日，已过 ${days} 天`;
}
