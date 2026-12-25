/** 信里写的一样商品，说的是单子上哪几行、那几行一共记了几件。收信补标价、改件数和「按邮件核对」都按这一条。 */
import { matchLines, sameItem, type MailLine } from "./mailItems.ts";
import { nameKey, type Folded, type RepeatRow } from "./stock.ts";

/** 这几行，连同并进来的 */
export const rowIds = (rows: readonly Folded<RepeatRow>[]): string[] => rows.flatMap((r) => [r.id, ...r.repeats]);

type Line = Pick<MailLine, "name" | "quantity" | "unitPrice">;
/** row：对上的那行；rows：信里这一行说的几行（含 row）；had：它们一共几件。 */
export type Counted<T> = { row: T; rows: T[]; had: number };

/**
 * 分开买的同名几行，信里常合成一行写：加起来比，不能拿其中一行去比，不然会多补一份。
 * 标价和信里不一样的那行是另一样，不算进来；信里自己就分几行写的，照旧一行对一行。
 * 值是空的：有几行都像，分不清是哪一行。
 */
export function countLines<T extends Folded<RepeatRow>, L extends Line>(own: readonly T[], lines: readonly L[], pair = true): Map<L, Counted<T> | null> {
  const hits = matchLines(own, lines, pair);
  const taken = new Set(hits.values());
  const out = new Map<L, Counted<T> | null>();
  for (const [l, hit] of hits) {
    const like = hit ? [hit] : own.filter((r) => !taken.has(r) && sameItem(r.name, l.name));
    const name = like[0]?.name ?? "";
    const fits = (r: T) => nameKey(r.name) === nameKey(name) && !r.cancelled && r.quantity > 0 && (r.unitPrice == null || l.unitPrice == null || Number(r.unitPrice) === l.unitPrice);
    const only = lines.every((x) => x === l || !(sameItem(x.name, l.name) || sameItem(x.name, name)));
    // 没对上哪一行的：像的几行要真没分别，才当成一样
    const few = (col: "unitPrice" | "sku") => new Set(like.flatMap((r) => r[col] || [])).size < 2;
    const row = hit ?? (only && like.every(fits) && few("unitPrice") && few("sku") ? like[0] : undefined);
    const rows = row && only && fits(row) ? own.filter((r) => r === row || (!taken.has(r) && fits(r))) : row ? [row] : [];
    out.set(l, row ? { row, rows, had: rows.reduce((n, r) => n + r.quantity, 0) } : null);
  }
  return out;
}

/** besides：另外几行一共几件，row 那行写 to - besides；repeats：和 row 写一样件数的几行；priceRows：信里的单价补到哪几行。 */
export type CountFix = { besides?: number; repeats?: string[]; priceRows: string[] };

/**
 * 件数要改成信里写的，改哪几行。
 * 分开买的几行只在 row 上加减，单价补到每一行：都有价，才不会因为一行件数多了又被当成记重复的。
 * 信里也没写单价的补不了，几行都写成一样多，算一份；记过「分开买」的除外，它们不会再并起来。
 */
export function countFix<T extends Folded<RepeatRow>>({ row, rows, had }: Counted<T>, l: Line): CountFix {
  const others = rows.filter((r) => r !== row);
  const apart = rows.filter((r) => r.unitPrice != null || r.sku || l.unitPrice != null).length > 1 || rows.filter((r) => r.apart).length > 1;
  const repeats = [...row.repeats, ...(apart ? [] : rowIds(others))];
  return { ...(apart && others.length ? { besides: had - row.quantity } : {}), ...(repeats.length ? { repeats } : {}), priceRows: rows.map((r) => r.priceRow) };
}
