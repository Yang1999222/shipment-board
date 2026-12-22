import { describe, expect, it } from "vitest";
import {
  LEDGER_COLUMNS,
  LEDGER_COLUMNS_KEY,
  intlNumbersOf,
  pageSelectionState,
  readLedgerColumns,
  toggleAllOnPage,
  toggleLedgerColumn,
  trackLegs,
  writeLedgerColumns,
} from "../src/lib/ledgerTable.ts";
import type { Shipment } from "../src/types.ts";

function ship(partial: Partial<Shipment> & { id: string }): Shipment {
  return {
    pageId: partial.id,
    notionUrl: "",
    name: "n",
    item: "Acme item",
    platform: "",
    orderId: "",
    carrier: "",
    trackingNo: "DEMO-INT-1001",
    status: "运输中",
    tone: "neutral",
    filterTag: "active",
    pct: 50,
    latest: "",
    eventAt: "2026-12-01T12:00:00.000Z",
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [],
    ...partial,
  };
}

function memStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe("ledgerTable columns", () => {
  it("defaults to the main columns, keeps order, ignores junk", () => {
    expect(readLedgerColumns(memStore())).toEqual(["intl", "cn", "stage", "latest", "cost"]);
    expect(readLedgerColumns(memStore({ [LEDGER_COLUMNS_KEY]: "not json" }))).toEqual(["intl", "cn", "stage", "latest", "cost"]);
    expect(readLedgerColumns(memStore({ [LEDGER_COLUMNS_KEY]: '["remark","intl","bogus",3]' }))).toEqual(["intl", "remark"]);
    expect(readLedgerColumns(memStore({ [LEDGER_COLUMNS_KEY]: "[]" }))).toEqual([]);
  });

  it("toggle keeps LEDGER_COLUMNS order and round-trips through storage", () => {
    const s = memStore();
    const next = toggleLedgerColumn(toggleLedgerColumn(["intl", "cn"], "eta"), "cn");
    expect(next).toEqual(["intl", "eta"]);
    writeLedgerColumns(next, s);
    expect(readLedgerColumns(s)).toEqual(["intl", "eta"]);
    expect(LEDGER_COLUMNS.map((c) => c.id)).toContain("remark");
  });
});

describe("ledgerTable tracking legs and selection", () => {
  it("splits by board column and copies intl numbers once each", () => {
    const intl = ship({ id: "a", trackingNo: "DEMO-INT-1001" });
    const dup = ship({ id: "b", trackingNo: "DEMO-INT-1001" });
    const dom = ship({ id: "c", trackingNo: "SF1234567890123", status: "待取件" });
    const none = ship({ id: "d", trackingNo: "" });
    expect(trackLegs(intl)).toEqual({ intl: "DEMO-INT-1001", domestic: "", domesticVerified: false });
    expect(trackLegs(dom)).toMatchObject({ intl: "", domestic: "SF1234567890123", domesticVerified: true });
    expect(trackLegs(none)).toEqual({ intl: "", domestic: "", domesticVerified: false });
    expect(intlNumbersOf([intl, dup, dom, none])).toEqual(["DEMO-INT-1001"]);
  });

  it("head checkbox: none → all → none; partial reads as some", () => {
    const page = ["a", "b", "c"];
    expect(pageSelectionState(new Set(), page)).toBe("none");
    expect(pageSelectionState(new Set(["b"]), page)).toBe("some");
    const all = toggleAllOnPage(new Set(["b"]), page);
    expect([...all]).toEqual(page);
    expect(pageSelectionState(all, page)).toBe("all");
    expect(toggleAllOnPage(all, page).size).toBe(0);
    expect(pageSelectionState(new Set(), [])).toBe("none");
  });
});
