/**
 * v2.32.0 新增订单 · 插入图片：还没写入台账的图片（Stitch「新增订单 · 插入图片 / 图片超限」）。
 *
 * - 确认写入前图片只在这台电脑的浏览器里（不上传）；切到别的页面再回来还在（存在这个模块里），
 *   刷新浏览器就没了（图片太大，不放进 localStorage 草稿）。
 * - 最多 9 张、单张 ≤10 MB，JPG / PNG / WEBP / HEIC；不合格的逐张说明原因。
 * - 第一张商品图是主图；拖动可以调顺序。
 */
import { checkOrderFile, ORDER_MAX_IMAGES, type DocKind, type PreparedImage } from "./imagesApi.ts";

export type OrderImageKind = "product" | DocKind;

export type DraftImage = {
  key: string;
  file: File;
  name: string;
  size: number;
  /** 浏览器里的预览地址（URL.createObjectURL） */
  preview: string;
  kind: OrderImageKind;
  source: "upload" | "paste";
  hash: string;
  /** processing 在本机压缩；ready 可以写入；uploading / done 写入时 */
  status: "processing" | "ready" | "uploading" | "done" | "failed";
  progress: number;
  prepared?: PreparedImage;
  error?: string;
};

export type Rejected = { name: string; size: number; reason: string };

let seq = 0;
export const nextKey = () => `oi-${Date.now().toString(36)}-${++seq}`;

/**
 * 默认类别：名字像面单的算面单；其余是商品图（粘贴的多半就是商品的截图）。
 * 已经有商品图了，名字又写着截图的，算订单截图。
 */
export function guessKind(name: string, hasProduct: boolean): OrderImageKind {
  if (/面单|waybill|label|運送状|送り状/i.test(name)) return "label";
  if (hasProduct && /截图|截屏|screenshot|screen ?shot|スクリーンショット|屏幕快照/i.test(name)) return "order_shot";
  return "product";
}

/**
 * 能加哪些、哪些不能（按顺序：格式 / 大小 → 重复 → 张数上限）。
 * `hashes` 是每个文件内容的 SHA-256（和 files 一一对应）。
 */
export function admitFiles(
  existing: Pick<DraftImage, "hash">[],
  files: { name: string; size: number; type: string; hash: string }[],
  max = ORDER_MAX_IMAGES,
): { accept: number[]; rejected: Rejected[] } {
  const accept: number[] = [];
  const rejected: Rejected[] = [];
  const seen = new Set(existing.map((e) => e.hash));
  let room = max - existing.length;
  files.forEach((f, i) => {
    const bad = checkOrderFile(f);
    if (bad) return void rejected.push({ name: f.name, size: f.size, reason: bad });
    if (seen.has(f.hash)) return void rejected.push({ name: f.name, size: f.size, reason: "和已添加的图片重复" });
    if (room <= 0) return void rejected.push({ name: f.name, size: f.size, reason: `超过 ${max} 张上限` });
    seen.add(f.hash);
    room -= 1;
    accept.push(i);
  });
  return { accept, rejected };
}

/** 主图：第一张商品图。 */
export function mainKeyOf(list: Pick<DraftImage, "key" | "kind">[]): string | null {
  return list.find((e) => e.kind === "product")?.key ?? null;
}

/** 拖动排序：把 from 挪到 to 的位置。 */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = list.slice();
  const [it] = next.splice(from, 1);
  next.splice(to, 0, it!);
  return next;
}

/** 切页面再回来还在：按表单（headingId）存一份。 */
const store = new Map<string, DraftImage[]>();
export function loadImages(key: string): DraftImage[] {
  return store.get(key) || [];
}
export function saveImages(key: string, list: DraftImage[]) {
  if (list.length) store.set(key, list);
  else store.delete(key);
}
