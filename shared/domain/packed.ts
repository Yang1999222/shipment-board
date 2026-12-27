/**
 * 一单分成几个包裹发时，每个包裹写哪几样（v3.11.0）。记在 order_item_allocations，页面、AI、合箱、最近删除写商品名都用这一条。
 *
 * - 分过的包裹只写它自己装的（contents）。取消了的不写；装的几样都取消了，照写，不然会写成别的包裹里的货。
 * - 别的包裹取消了、删掉了，只剩这一个：还是只写它自己装的，没分出去的不知道在哪。
 * - 别的包裹分过、这个还没分到东西：写这一单还没分出去的那几样（left）；都分完了，写整单的。
 * - 这一单就一个包裹、东西都在里面，或者哪个都没分过：两样都没有，写整单的（返回 null）。
 */
export type PackedItem = { itemId: string; quantity: number; /** 这样已经取消了 */ cancelled?: true };
/** 服务端给每个包裹带的，最多有一样 */
export type Packed = { contents?: PackedItem[]; left?: PackedItem[] };

export function packedGoods<T extends { id: string }>(items: readonly T[], of: Packed | undefined): { item: T; quantity: number }[] | null {
  const all = of?.contents ?? of?.left ?? [];
  const live = all.filter((c) => !c.cancelled);
  const inside = live.length ? live : all;
  const goods = items.flatMap((item) => {
    const here = inside.find((c) => c.itemId === item.id);
    return here ? [{ item, quantity: here.quantity }] : [];
  });
  return goods.length ? goods : null;
}
