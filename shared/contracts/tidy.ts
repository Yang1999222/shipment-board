import type { TidyItem } from "../domain/tidy.ts";

/** GET /api/tidy：只有个数，不含 0 的。帮手 403。 */
export type TidySummary = { ok: true; items: TidyItem[] };
