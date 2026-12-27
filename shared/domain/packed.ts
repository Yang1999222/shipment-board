/**
 * 一单分成几个包裹发时，每个包裹装着哪几样（v3.11.0）。记在 order_item_allocations，页面、AI、合箱、最近删除写商品名都用这一条。
 *
 * - 分过的包裹只写它自己装的；这一单就这一个包裹，或者这个包裹没分过，写整单的（返回 null）。
 * - 取消了的不写；装的几样都取消了，照写，不然会写成别的包裹里的货。
 */
export type PackedItem = { itemId: string; quantity: number; /** 这样已经取消了 */ cancelled?: true };

export function packedGoods<T extends { id: string }>(items: readonly T[], contents: readonly PackedItem[] | undefined, packages: number): { item: T; quantity: number }[] | null {
  if (packages < 2 || !contents?.length) return null;
  const live = contents.filter((c) => !c.cancelled);
  const inside = live.length ? live : contents;
  const goods = items.flatMap((item) => {
    const here = inside.find((c) => c.itemId === item.id);
    return here ? [{ item, quantity: here.quantity }] : [];
  });
  return goods.length ? goods : null;
}
