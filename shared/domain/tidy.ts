/**
 * v3.7 数据整理：主界面把数据里不准、缺的地方列成一张单子，按顺序一项项点。
 * 先后有讲究：先改件数，合并重复的单时才不会挑错；名字统一了再补价格、归类。
 */
export const TIDY_KINDS = ["mail", "dup", "names", "price", "fee", "refund", "category", "review"] as const;
export type TidyKind = (typeof TIDY_KINDS)[number];
/** extra：mail = 多记（正）或少记（负）了几件；dup = 多出来几张单（分开买的不算） */
export type TidyItem = { kind: TidyKind; total: number; extra?: number };

/** 没数出来的时候，拿什么称呼这一项；和点开的窗口同名 */
export const TIDY_NAME: Record<TidyKind, string> = { mail: "按邮件核对", dup: "重复的订单", names: "统一写法", price: "补价格", fee: "转运商邮件里的费用", refund: "退款信里的钱", category: "没有分类的单", review: "核实队列" };

export type TidyText = { title: string; why: string; action: string };

export function tidyText({ kind, total, extra = 0 }: TidyItem): TidyText {
  switch (kind) {
    case "mail":
      return {
        title: `${total} 单的件数或金额和邮件对不上`,
        why: extra > 0 ? `加减下来多记了 ${extra} 件，库存和占用资金跟着偏多` : extra < 0 ? `加减下来少记了 ${-extra} 件，库存跟着偏少` : "看过再改，库存和占用资金会跟着变",
        action: "去核对",
      };
    case "dup":
      return { title: `${total} 个订单号记了好几张单`, why: extra ? `多出来 ${extra} 张，件数和资金被重复算` : "像是一个订单买了几样、分开录的，看一眼就行", action: extra ? "去合并" : "去看看" };
    case "names":
      return { title: `${total} 处平台、承运商或订单号写法不统一`, why: "存成了几种写法，有的还没写明是哪个平台", action: "去统一" };
    case "price":
      return { title: `${total} 单没填价格`, why: "成本、占用资金和利润里没算它们", action: "去补价格" };
    case "fee":
      return { title: `${total} 封转运商的信里有费用没记`, why: "记上以后，转运的货成本才完整", action: "去看看" };
    case "refund":
      return { title: `${total} 笔退款信里写了，还没记`, why: "记上以后，成本才会跟着减", action: "去看看" };
    case "category":
      return { title: `${total} 单没有分类`, why: "分好以后，能看哪类货赚钱、哪类压货", action: "去分类" };
    case "review":
      return { title: `${total} 条拿不准，等你看`, why: "认不出是哪一单，或者和已有的单对上了，没有自动记", action: "去核实" };
  }
}

/** 件数和资金现在准不准：前两项没清完就提醒一句。 */
export const numbersOff = (items: readonly TidyItem[]) => items.some((i) => i.total > 0 && (i.kind === "mail" || (i.kind === "dup" && Boolean(i.extra))));

/** 点了「先不管」的：记当时的个数，以后变多了再出来。 */
export type TidyHidden = Partial<Record<TidyKind, number>>;
export const shownTidy = (items: readonly TidyItem[], hidden: TidyHidden) => items.filter((i) => i.total > (hidden[i.kind] ?? 0));
