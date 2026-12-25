/** 从最近删除恢复完，提示条怎么写。商品名是编的。 */
import { describe, expect, it } from "vitest";
import { restoreText, type RestoreReply } from "../src/lib/trashApi.ts";

type Reply = Pick<RestoreReply, "restored" | "failed" | "notes">;
const CUP = "DEMO 保温杯";
const LONG = "DEMO 蓝牙耳机 主动降噪 最长 40 小时续航 可连两台设备 黑色";
const entries = (...titles: string[]) => titles.map((title, i) => ({ id: `r${i}`, title })) as Reply["restored"];
const say = (r: Partial<Reply>) => restoreText({ restored: [], failed: [], notes: [], ...r });

describe("恢复完的提示", () => {
  it("没有要核对的：一句话，不用多停", () => {
    expect(say({ restored: entries(CUP) })).toEqual({ text: `已恢复 ${CUP}，已重新开始物流跟踪`, toRead: false });
    expect(say({ restored: entries(CUP, LONG) })).toEqual({ text: "已恢复 2 个运单，已重新开始物流跟踪", toRead: false });
  });
  it("有要核对的：写全，停久一点；商品名太长的截短", () => {
    expect(say({ restored: entries(LONG), notes: [{ id: "r0", title: LONG, note: "请核对金额" }] })).toEqual({ text: `已恢复 ${LONG.slice(0, 24)}…。请核对金额。`, toRead: true });
  });
  it("一次恢复几个：每条都写是哪一个；多了的只列名字", () => {
    const note = (title: string, n: number) => ({ id: `n${n}`, title, note: `第 ${n} 处` });
    expect(say({ restored: entries("甲", "乙"), notes: [note("甲", 1), note("乙", 2)] }).text).toBe("已恢复 2 个运单。甲：第 1 处。乙：第 2 处。");
    expect(say({ restored: entries("甲", "乙"), notes: [note("甲", 1), note("乙", 2), note("甲", 3), note("丙", 4), note("丙", 5)] }).text).toBe("已恢复 2 个运单。甲：第 1 处。乙：第 2 处。甲：第 3 处。还有 2 处也要核对：丙。");
  });
  it("没恢复成：说原因；恢复了一部分的，两样都说", () => {
    const failed = [{ id: "f", title: CUP, reason: "先恢复那一张" }];
    expect(say({ failed })).toEqual({ text: `没有恢复。${CUP}：先恢复那一张`, toRead: true });
    expect(say({ failed, restored: entries("甲"), notes: [{ id: "r0", title: "甲", note: "请核对金额" }] }).text).toBe(`已恢复 甲。1 个没有恢复，${CUP}：先恢复那一张。请核对金额。`);
  });
});
