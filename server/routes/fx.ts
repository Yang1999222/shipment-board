/** 汇率 + 账单 routes. Rates come from the server; the browser never calls an FX API. */
import type { Route } from "../http/router.ts";
import { send } from "../http/respond.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { cachedBill } from "../services/bill.ts";
import { moneyYears, yearFees } from "../services/costs.ts";
import { latestRatesView, refreshIfStale } from "../services/fxRates.ts";

export const fxRoutes: Route[] = [
  {
    // Newest snapshot for the calculator; an old one is refreshed in the background.
    method: "GET",
    pattern: "/api/fx/rates",
    handle: async ({ res, db }) => {
      void refreshIfStale(db);
      send(res, 200, { ok: true, ...(await latestRatesView(db)) });
    },
  },
  {
    // 「刷新汇率」: fetch now, whatever the age.
    method: "POST",
    pattern: "/api/fx/refresh",
    handle: async ({ res, db }) => {
      const limited = checkRateLimit("fx_refresh");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      const r = await refreshIfStale(db, { force: true });
      const view = await latestRatesView(db);
      if (!r.refreshed) {
        send(res, 200, {
          ...view,
          ok: false,
          message: `汇率刷新失败，继续使用 ${view.day} 的汇率${"message" in r && r.message ? `（${r.message}）` : ""}`,
        });
        return;
      }
      send(res, 200, { ok: true, ...view, message: "已更新到最新汇率" });
    },
  },
  {
    // ?year=2026; default = the latest year with orders.
    method: "GET",
    pattern: "/api/bill",
    handle: async ({ res, url, db }) => {
      const raw = url.searchParams.get("year");
      let year: number | undefined;
      if (raw !== null) {
        year = Number(raw);
        if (!Number.isInteger(year) || year < 1990 || year > 2100) {
          send(res, 400, { ok: false, message: "year 须为 1990–2100 的年份" });
          return;
        }
      }
      let bill = await cachedBill(db, { year });
      // 没下单、只付过费用或者卖出过的年份也能选；没指定就打开最近的一年
      const years = [...new Set([...bill.years, ...(await moneyYears(db))])].sort((a, b) => b - a);
      if (year === undefined && years[0] !== bill.year) bill = await cachedBill(db, { year: years[0] });
      // v3 转运费、税费另列一行：不混进订单合计，也不进账单缓存（记一笔费用不改订单）
      send(res, 200, { ...bill, years, fees: await yearFees(db, bill.year) });
    },
  },
];
