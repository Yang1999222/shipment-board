/** 我的转运 · 添加包裹里的几样商品（v3.13.0）：每样有名称、件数、几张图；图存好以后才传。 */
import { MAX_PACKAGE_GOODS } from "../../shared/domain/parcels.ts";
import { checkFile, ORDER_MAX_IMAGES } from "./imagesApi.ts";
import { admitFiles, type Rejected } from "./orderImageDraft.ts";

export type GoodsImage = { key: string; file: File; hash: string };
export type PackageGoods = {
  key: string;
  name: string;
  qty: string;
  images: GoodsImage[];
  /** 复用历史商品的图（media_images.id），排在自己加的图前面 */
  reuseImage: string | null;
  /** 复用填进来之前的值，撤销时放回去；没有的就是自己填的 */
  was: { name?: string; image?: string | null };
};

let seq = 0;
export const newGoods = (patch: Partial<PackageGoods> = {}): PackageGoods => ({ key: `pg-${++seq}`, name: "", qty: "1", images: [], reuseImage: null, was: {}, ...patch });

export const goodsTyped = (g: PackageGoods): boolean => Boolean(g.name.trim() || g.images.length || g.reuseImage);

/** 能不能再加一样 */
export const canAddGoods = (rows: readonly PackageGoods[]): boolean => rows.length < MAX_PACKAGE_GOODS;

export type ReadGoods = {
  /** 发给服务端的几样 */
  items: { name: string; quantity: number; reuseImageId?: string }[];
  /** 图挂到第几样；null = 只放了图、没写名称，挂到整单。first = 这一样的主图 */
  photos: { image: GoodsImage; item: number | null; first: boolean }[];
};

/** 几行读成要存的；空着的行不算。写不清的返回哪一样、哪里不对。 */
export function readGoods(rows: readonly PackageGoods[]): ReadGoods | { error: string; key: string } {
  const typed = rows.filter(goodsTyped);
  const out: ReadGoods = { items: [], photos: [] };
  for (const g of typed) {
    const name = g.name.trim();
    const nth = typed.length > 1 ? `第 ${rows.indexOf(g) + 1} 样` : "商品";
    const quantity = Number(g.qty.trim() || "1");
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 9999) return { error: `${nth}的数量要是 1 到 9999 的整数`, key: g.key };
    // 只有一样时不写名称也能存图（以前就行）；几样的、用了以前那张图的，不写名称分不清图是谁的
    if (!name && (typed.length > 1 || g.reuseImage)) return { error: `${nth}放了图，还没写名称`, key: g.key };
    if (name) out.items.push({ name, quantity, ...(g.reuseImage ? { reuseImageId: g.reuseImage } : {}) });
    const item = name ? out.items.length - 1 : null;
    out.photos.push(...g.images.map((image, i) => ({ image, item, first: i === 0 && !g.reuseImage })));
  }
  return out;
}

/** 给一样商品加几张图：格式、大小不行的，重复的，超过张数的不收，逐张说明。hashes 和 files 一一对应。 */
export function addImages(g: PackageGoods, files: readonly File[], hashes: readonly string[]): { goods: PackageGoods; rejected: Rejected[] } {
  const rejected: Rejected[] = [];
  const good: { file: File; hash: string }[] = [];
  files.forEach((file, i) => {
    const bad = checkFile(file);
    if (bad) rejected.push({ name: file.name, size: file.size, reason: bad });
    else good.push({ file, hash: hashes[i]! });
  });
  const r = admitFiles(g.images, good.map(({ file, hash }) => ({ name: file.name, size: file.size, type: file.type, hash })), ORDER_MAX_IMAGES - (g.reuseImage ? 1 : 0));
  const added = r.accept.map((i): GoodsImage => ({ key: `pi-${++seq}`, ...good[i]! }));
  return { goods: added.length ? { ...g, images: [...g.images, ...added] } : g, rejected: [...rejected, ...r.rejected] };
}

/** 没加进来的几张图，合成一句话。 */
export function rejectedText(list: readonly Rejected[]): string {
  if (!list.length) return "";
  return list.length === 1 ? `「${list[0]!.name}」没加进来：${list[0]!.reason}` : `${list.length} 张图没加进来：${[...new Set(list.map((r) => r.reason))].join("；")}`;
}
