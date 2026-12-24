import { describe, expect, it } from "vitest";
import { numbersOff, shownTidy, TIDY_KINDS, tidyText } from "../../shared/domain/tidy.ts";

describe("数据整理的说法", () => {
  it("每一项都有标题、为什么、按钮", () => {
    for (const kind of TIDY_KINDS) {
      const t = tidyText({ kind, total: 3 });
      expect(t.title).toContain("3");
      expect(t.why && t.action).toBeTruthy();
    }
  });
  it("件数多记和少记说得不一样，两边抵消时不写个数", () => {
    expect(tidyText({ kind: "mail", total: 2, extra: 12 }).why).toContain("多记了 12 件");
    expect(tidyText({ kind: "mail", total: 2, extra: -1 }).why).toContain("少记了 1 件");
    expect(tidyText({ kind: "mail", total: 2 }).why).not.toMatch(/\d/);
  });
  it("前两项没清完，才说件数和资金不准", () => {
    expect(numbersOff([{ kind: "dup", total: 1, extra: 1 }])).toBe(true);
    expect(numbersOff([{ kind: "dup", total: 1 }]), "都是分开买的，没有多算").toBe(false);
    expect(tidyText({ kind: "dup", total: 1 }).why).not.toContain("重复算");
    expect(numbersOff([{ kind: "price", total: 1 }])).toBe(false);
  });
  it("先不管的不再列，变多了再出来", () => {
    const items = [{ kind: "price", total: 5 }, { kind: "review", total: 2 }] as const;
    expect(shownTidy(items, { price: 5 }).map((i) => i.kind)).toEqual(["review"]);
    expect(shownTidy(items, { price: 4 })).toHaveLength(2);
  });
});
