/** 添加包裹 · 几样商品、每样几张图（v3.13.0）。数据是编的。 */
import { describe, expect, it } from "vitest";
import { addImages, canAddGoods, goodsTyped, newGoods, readGoods, rejectedText, type PackageGoods } from "../src/lib/packageGoods.ts";

const file = (name: string, type = "image/png", size = 10) => new File([new Uint8Array(size)], name, { type });
const withPics = (g: PackageGoods, ...names: string[]) => addImages(g, names.map((n) => file(n)), names).goods;
const ok = (rows: PackageGoods[]) => {
  const r = readGoods(rows);
  if ("error" in r) throw new Error(r.error);
  return r;
};

describe("几张图", () => {
  it("一次加几张、再加几张，都按先后排；重复的不收", () => {
    let g = withPics(newGoods({ name: "Acme 水壶" }), "a.png", "b.png");
    const again = addImages(g, [file("b.png"), file("c.png")], ["b.png", "c.png"]);
    expect(rejectedText(again.rejected)).toBe("「b.png」没加进来：和已添加的图片重复");
    g = again.goods;
    expect(g.images.map((i) => i.file.name)).toEqual(["a.png", "b.png", "c.png"]);
  });

  it("格式不行的、太大的、超过 9 张的不收，说清楚为什么；行的照样收", () => {
    const r = addImages(newGoods(), [file("x.gif", "image/gif"), file("ok.png"), file("big.png", "image/png", 10 * 1024 * 1024 + 1)], ["1", "2", "3"]);
    expect(r.goods.images.map((i) => i.file.name)).toEqual(["ok.png"]);
    expect(r.rejected.map((x) => x.name)).toEqual(["x.gif", "big.png"]);
    const names = Array.from({ length: 11 }, (_, i) => `${i}.png`);
    const full = addImages(newGoods(), names.map((n) => file(n)), names);
    expect([full.goods.images.length, full.rejected.length]).toEqual([9, 2]);
    expect(rejectedText(full.rejected)).toBe("2 张图没加进来：超过 9 张上限");
    // 复用的那张也占一个位置
    expect(addImages(newGoods({ reuseImage: "x" }), names.map((n) => file(n)), names).goods.images).toHaveLength(8);
  });
});

describe("要存的", () => {
  it("空着的行不算；图跟着自己那一样，第一张是主图", () => {
    const r = ok([withPics(newGoods({ name: " Acme 水壶 ", qty: "2" }), "a.png", "b.png"), newGoods(), withPics(newGoods({ name: "Acme 键盘", qty: "" }), "c.png")]);
    expect(r.items).toEqual([{ name: "Acme 水壶", quantity: 2 }, { name: "Acme 键盘", quantity: 1 }]);
    expect(r.photos.map((p) => [p.image.file.name, p.item, p.first])).toEqual([["a.png", 0, true], ["b.png", 0, false], ["c.png", 1, true]]);
  });

  it("用着以前的图又加了新的：以前那张是主图，新的跟在后面", () => {
    const r = ok([withPics(newGoods({ name: "Acme 水壶", reuseImage: "old" }), "a.png")]);
    expect(r.items).toEqual([{ name: "Acme 水壶", quantity: 1, reuseImageId: "old" }]);
    expect(r.photos.map((p) => p.first)).toEqual([false]);
  });

  it("什么都没填也能存；只有一样时只放图不写名称，图挂到整单", () => {
    expect(ok([newGoods()])).toEqual({ items: [], photos: [] });
    expect(ok([withPics(newGoods(), "a.png")])).toMatchObject({ items: [], photos: [{ item: null, first: true }] });
  });

  it("说不清的不存，写明是第几样", () => {
    const pic = withPics(newGoods(), "a.png");
    expect(readGoods([newGoods({ name: "Acme 笔" }), pic])).toEqual({ error: "第 2 样放了图，还没写名称", key: pic.key });
    expect(readGoods([newGoods({ reuseImage: "old" })])).toMatchObject({ error: "商品放了图，还没写名称" });
    for (const qty of ["0", "1.5", "x", "10000"]) expect(readGoods([newGoods({ name: "Acme 笔", qty })])).toMatchObject({ error: "商品的数量要是 1 到 9999 的整数" });
  });

  it("改过件数、没写别的，不算填过；最多 20 样", () => {
    expect(goodsTyped(newGoods({ qty: "3" }))).toBe(false);
    expect(canAddGoods(Array.from({ length: 19 }, () => newGoods()))).toBe(true);
    expect(canAddGoods(Array.from({ length: 20 }, () => newGoods()))).toBe(false);
  });
});
