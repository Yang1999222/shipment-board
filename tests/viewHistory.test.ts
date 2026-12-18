import { describe, expect, it } from "vitest";
import {
  canGoBack,
  canGoForward,
  createViewHistory,
  currentView,
  goBack,
  goForward,
  pushView,
} from "../src/lib/viewHistory.ts";

describe("viewHistory", () => {
  it("tracks back and forward across pushes", () => {
    let h = createViewHistory("ledger");
    h = pushView(h, "tasks");
    h = pushView(h, "review");
    expect(currentView(h)).toBe("review");
    expect(canGoBack(h)).toBe(true);
    expect(canGoForward(h)).toBe(false);

    h = goBack(h);
    expect(currentView(h)).toBe("tasks");
    expect(canGoForward(h)).toBe(true);

    h = goForward(h);
    expect(currentView(h)).toBe("review");
  });

  it("drops forward entries on a new push and ignores duplicates", () => {
    let h = createViewHistory("ledger");
    h = pushView(h, "tasks");
    h = pushView(h, "review");
    h = goBack(h);
    h = pushView(h, "trackWatch");
    expect(h.entries).toEqual(["ledger", "tasks", "trackWatch"]);
    expect(canGoForward(h)).toBe(false);

    const same = pushView(h, "trackWatch");
    expect(same).toBe(h);
  });

  it("clamps at the ends", () => {
    const h = createViewHistory("ledger");
    expect(goBack(h)).toBe(h);
    expect(goForward(h)).toBe(h);
  });
});
