/** v2.66.3 npm 改写的 package-lock.json 不再挡住升级 / 回退。 */
import { describe, expect, it } from "vitest";
import { realEdits, regeneratedEdits } from "../scripts/lib/gitDirty.mjs";

describe("改过的文件（升级前检查）", () => {
  it("ignores package-lock.json written by npm, keeps real edits", () => {
    expect(realEdits(" M package-lock.json\n")).toEqual([]);
    expect(regeneratedEdits(" M package-lock.json\n")).toEqual(["package-lock.json"]);
    expect(realEdits(" M package-lock.json\n M src/App.tsx\nM  server/index.ts")).toEqual([" M src/App.tsx", "M  server/index.ts"]);
    expect(realEdits(" M sub/package-lock.json")).toEqual([" M sub/package-lock.json"]);
    expect(realEdits("R  old.ts -> package-lock.json")).toEqual([]);
    expect(realEdits("")).toEqual([]);
    expect(regeneratedEdits(" M src/App.tsx")).toEqual([]);
  });
});
