/** v2.32.0 新增订单 · 插入图片：能不能加（格式 / 大小 / 重复 / 9 张上限）、默认类别、主图、排序。 */
import { describe, expect, it } from "vitest";
import { checkOrderFile, fileType, ORDER_MAX_IMAGES } from "../src/lib/imagesApi.ts";
import { admitFiles, guessKind, loadImages, mainKeyOf, moveItem, saveImages, type DraftImage } from "../src/lib/orderImageDraft.ts";

const MB = 1024 * 1024;
const f = (name: string, size = MB, type = "image/jpeg", hash = name) => ({ name, size, type, hash });

describe("新增订单 · 插入图片", () => {
  it("文件检查：格式、10 MB、空文件；HEIC 按扩展名也认", () => {
    expect(checkOrderFile({ type: "image/png", size: MB })).toBeNull();
    expect(checkOrderFile({ type: "image/heic", size: MB })).toBeNull();
    expect(checkOrderFile({ type: "", size: MB, name: "IMG_2041.HEIC" })).toBeNull();
    expect(checkOrderFile({ type: "application/pdf", size: MB, name: "scan.pdf" })).toBe("不支持的格式，仅支持 JPG / PNG / WEBP / HEIC");
    expect(checkOrderFile({ type: "image/heic", size: 14.6 * MB })).toBe("超过 10 MB 上限");
    expect(checkOrderFile({ type: "image/jpeg", size: 0 })).toBe("文件是空的");
    expect(fileType({ type: "", name: "a.JPG" })).toBe("image/jpeg");
  });

  it("能加几张：不合格的逐张说明，重复的不加，满 9 张后其余说明上限", () => {
    const have = Array.from({ length: 7 }, (_, i) => ({ hash: `h${i}` }));
    const r = admitFiles(have, [
      f("IMG_2041.HEIC", 14.6 * MB, "image/heic"),
      f("scan.pdf", MB, "application/pdf"),
      f("dup.jpg", MB, "image/jpeg", "h3"),
      f("a.jpg"),
      f("b.png", MB, "image/png"),
      f("c.webp", MB, "image/webp"),
    ]);
    expect(r.accept).toEqual([3, 4]);
    expect(r.rejected.map((x) => [x.name, x.reason])).toEqual([
      ["IMG_2041.HEIC", "超过 10 MB 上限"],
      ["scan.pdf", "不支持的格式，仅支持 JPG / PNG / WEBP / HEIC"],
      ["dup.jpg", "和已添加的图片重复"],
      ["c.webp", `超过 ${ORDER_MAX_IMAGES} 张上限`],
    ]);
    // 同一批里两张一样的也只加一张
    expect(admitFiles([], [f("x.jpg", MB, "image/jpeg", "same"), f("y.jpg", MB, "image/jpeg", "same")]).accept).toEqual([0]);
  });

  it("默认类别：粘贴的、像截图的是订单截图；像面单的是面单；其余商品图", () => {
    expect(guessKind("粘贴的截图-101530.png", "paste")).toBe("order_shot");
    expect(guessKind("Screenshot 2026-12-13.png", "upload")).toBe("order_shot");
    expect(guessKind("顺丰面单.jpg", "upload")).toBe("label");
    expect(guessKind("shipping-label.png", "upload")).toBe("label");
    expect(guessKind("IMG_0001.jpg", "upload")).toBe("product");
  });

  it("主图是第一张商品图；排序", () => {
    expect(mainKeyOf([{ key: "a", kind: "label" }, { key: "b", kind: "product" }, { key: "c", kind: "product" }])).toBe("b");
    expect(mainKeyOf([{ key: "a", kind: "order_shot" }])).toBeNull();
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveItem(["a", "b", "c"], 0, 5)).toEqual(["a", "b", "c"]);
  });

  it("切页面再回来还在（按表单各存一份），清空后不留", () => {
    const one = { key: "k" } as DraftImage;
    saveImages("form-a", [one]);
    expect(loadImages("form-a")).toEqual([one]);
    expect(loadImages("form-b")).toEqual([]);
    saveImages("form-a", []);
    expect(loadImages("form-a")).toEqual([]);
  });
});
