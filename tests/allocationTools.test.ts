/** 商品分配：载入时带出已经存着的，不能一保存就把别的行清掉。商品、单号全是编的。 */
import { expect, it } from "vitest";
import { itemOptions, startRows } from "../src/lib/allocationsApi.ts";

const items = itemOptions([
  { id: "c", name: "DEMO 台灯", quantity: 3 },
  { id: "b", name: "DEMO 保温杯", quantity: 1 },
  { id: "a", name: "DEMO 保温杯", quantity: 2, cancelled: true },
]);
const pkgs = [{ id: "p2" }, { id: "p1" }];

it("同名的几行标上第几行，取消了的写出来", () => {
  expect(items.map((i) => i.label)).toEqual(["DEMO 保温杯 ×2（第 1 行）（已取消）", "DEMO 保温杯 ×1（第 2 行）", "DEMO 台灯 ×3"]);
});

it("存过的都带出来，一行不少；不同名的商品也在", () => {
  const saved = [
    { orderItemId: "c", packageId: "p1", quantity: 2, itemName: "DEMO 台灯" },
    { orderItemId: "b", packageId: "p2", quantity: 1 },
    { orderItemId: "c", packageId: "p2", quantity: 1 },
  ];
  expect(startRows(saved, items, pkgs)).toEqual([
    { orderItemId: "b", packageId: "p2", quantity: 1 },
    { orderItemId: "c", packageId: "p2", quantity: 1 },
    { orderItemId: "c", packageId: "p1", quantity: 2 },
  ]);
});

it("一行都没存过才给默认那一行；没有商品或包裹就不给", () => {
  expect(startRows([], items, pkgs)).toEqual([{ orderItemId: "a", packageId: "p2", quantity: 1 }]);
  expect(startRows([], items, [])).toEqual([]);
});
