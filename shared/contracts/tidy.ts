import type { TidyItem, TidyKind } from "../domain/tidy.ts";

/** GET /api/tidy：只有个数，不含 0 的；missed 是这次没数出来的几项（不是没有）。帮手 403。 */
export type TidySummary = { ok: true; items: TidyItem[]; missed: TidyKind[] };
