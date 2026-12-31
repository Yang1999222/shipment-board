import { useEffect, useMemo, useState } from "react";
import { orderDayText, RATE_DAY_NOTE } from "../../shared/domain/orderDayText.ts";
import { CNY_2DP, SKIP_LABEL, billToCsv, fetchBill, formatCny, rateLabel, type Bill, type BillOrder } from "../lib/fxApi.ts";
import { formatIn } from "../lib/fxCalc.ts";
import { useQuery } from "@tanstack/react-query";
import { Profit, yuan } from "../components/stock/parts.tsx";
import { fetchSummary, summaryKey } from "../lib/stockApi.ts";
import { normalizeCurrency } from "../fx/currencyCode.ts";
import { shanghaiDateKey } from "../lib/tasksApi.ts";

const BILL_ROWS_FIRST = 100;
const BILL_ROWS_MORE = 200;

/** v2.31.0 运单已删、账单保留（删除时没勾「同时删除关联的账单记录」）。 */
function DeletedTag() {
  return (
    <span className="bill-deleted" title="这个运单已删除；删除时选择了保留账单，所以仍计入合计">
      已删除运单
    </span>
  );
}

/** 费用明细的「状态」列（v2.2.0，设计稿「已确认 / 待核实」）。 */
function BillStatus({ o }: { o: BillOrder }) {
  if (!o.cny) {
    return (
      <span className="bill-status" data-tone="warn" title={SKIP_LABEL[o.skipped || "no_amount"]}>
        ⏱ 未计入
      </span>
    );
  }
  if (o.cny.rateSource === "builtin") {
    return (
      <span className="bill-status" data-tone="warn" title="还没联网取到这天的汇率，先按内置汇率折算">
        ⏱ 内置汇率
      </span>
    );
  }
  if (o.cny.rateSource === "manual") {
    return (
      <span className="bill-status" data-tone="ok" title={`用汇率换算页锁定的汇率：1 单位 = ${o.cny.rate} 人民币`}>
        ✓ 手动汇率
      </span>
    );
  }
  return (
    <span className="bill-status" data-tone="ok">
      ✓ 已计入
    </span>
  );
}

/** 「还有 N 笔 · 再显示 M 笔」 under a long table. */
function MoreRows({ total, shown, onMore }: { total: number; shown: number; onMore: () => void }) {
  const rest = total - shown;
  if (rest <= 0) return null;
  return (
    <button type="button" className="btn-ghost btn-sm bill-more" onClick={onMore}>
      还有 {rest} 笔 · 再显示 {Math.min(rest, BILL_ROWS_MORE)} 笔
    </button>
  );
}

/** 卖出和利润（进销存算好的）；和上面的采购花费分开，不混在一个合计里。 */
function BillProfit({ year, month }: { year: number; month: string | null }) {
  const q = useQuery({ queryKey: summaryKey(year), queryFn: () => fetchSummary(year), staleTime: 60_000 });
  const months = q.data?.months;
  if (!months?.some((m) => m.count)) return null;
  const sum = (list: typeof months, k: "revenue" | "realized" | "expected") => list.reduce((a, m) => a + Number(m[k]), 0).toFixed(2);
  const row = (label: string, list: typeof months) => {
    const unknown = list.reduce((a, m) => a + m.unknown, 0);
    return (
      <tr>
        <th scope="row">{label}</th>
        <td>{list.reduce((a, m) => a + m.count, 0)} 笔</td>
        <td>{yuan(sum(list, "revenue"))}</td>
        <td><Profit value={sum(list, "realized")} /></td>
        <td>{yuan(sum(list, "expected"))}{unknown ? <small> · {unknown} 笔没填成本，没算</small> : null}</td>
      </tr>
    );
  };
  const now = months.filter((m) => m.month === month);
  return (
    <div className="settings-card">
      <div className="settings-card-head"><h3>卖出和利润</h3><span className="field-hint">利润 = 卖价 − 成本 − 手续费 − 运费，每笔明细在「卖出」页</span></div>
      <div className="bill-profit-wrap">
        <table className="bill-table bill-profit">
          <thead><tr><th scope="col">时间</th><th scope="col">卖出</th><th scope="col">成交额</th><th scope="col">已实现利润</th><th scope="col">预计还有</th></tr></thead>
          <tbody>{month && now.length ? row(`${Number(month.slice(5))} 月`, now) : null}{row(`${year} 年`, months)}</tbody>
        </table>
      </div>
    </div>
  );
}

function currentMonthKey(year: number): string {
  // 按北京时间，和账单里的日期一样
  const now = shanghaiDateKey(Date.now()).slice(0, 7);
  return now.startsWith(`${year}-`) ? now : `${year}-12`;
}

function monthLabel(month: string): string {
  return `${Number(month.slice(5))} 月`;
}

/**
 * 账单: Stitch month summary + fee table, with year/CSV/charts kept below.
 */
export function BillPage({
  apiOnline,
  onOpenOrder,
  onOpenFx,
}: {
  apiOnline: boolean;
  onOpenOrder: (orderId: string) => void;
  onOpenFx?: () => void;
}) {
  const [year, setYear] = useState<number | undefined>(undefined);
  const [bill, setBill] = useState<Bill | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // Long tables start at BILL_ROWS_FIRST rows (5000 orders = 2000+ rows / 17k
  // elements and a 0.2–0.3 s stall). The limit resets when the list changes.
  const [feeLimit, setFeeLimit] = useState({ key: "", n: BILL_ROWS_FIRST });
  const [yearLimit, setYearLimit] = useState({ key: "", n: BILL_ROWS_FIRST });
  const [month, setMonth] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);

  useEffect(() => {
    if (!apiOnline) return;
    let cancelled = false;
    fetchBill(year)
      .then((b) => {
        if (cancelled) return;
        setBill(b);
        setError("");
      })
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [apiOnline, year]);

  const maxMonth = useMemo(() => Math.max(0, ...(bill?.months || []).map((m) => Number(m.cny))), [bill]);
  const maxPlatform = useMemo(() => Math.max(0, ...(bill?.byPlatform || []).map((p) => Number(p.cny))), [bill]);
  const shown = useMemo(
    () => (bill ? (month ? bill.orders.filter((o) => o.day.startsWith(month)) : bill.orders) : []),
    [bill, month],
  );

  const focusMonth = useMemo(() => {
    if (!bill) return null;
    return month || currentMonthKey(bill.year);
  }, [bill, month]);

  const monthSummary = useMemo(() => {
    if (!bill || !focusMonth) return { cny: "0", count: 0, orders: [] as BillOrder[] };
    const row = bill.months.find((m) => m.month === focusMonth);
    const orders = bill.orders.filter((o) => o.day.startsWith(focusMonth));
    return {
      cny: row?.cny ?? "0",
      count: row?.count ?? orders.filter((o) => o.cny).length,
      orders,
    };
  }, [bill, focusMonth]);

  const feeKey = `${bill?.year ?? ""}|${focusMonth ?? ""}`;
  const feeN = feeLimit.key === feeKey ? feeLimit.n : BILL_ROWS_FIRST;
  const yearKey = `${bill?.year ?? ""}|${month ?? ""}`;
  const yearN = yearLimit.key === yearKey ? yearLimit.n : BILL_ROWS_FIRST;

  const sampleRateHint = useMemo(() => {
    const withRate = monthSummary.orders.find((o) => o.cny && o.currency);
    if (!withRate?.cny || !withRate.currency) return null;
    const code = normalizeCurrency(withRate.currency) || withRate.currency;
    const demo = withRate.cny.rateSource === "builtin";
    return {
      text: `1 ${code} = ${withRate.cny.rate} CNY${demo ? "（示例）" : ""}`,
      demo,
    };
  }, [monthSummary.orders]);

  if (!apiOnline) return <p className="form-msg form-msg-error">服务端离线，账单需要服务端数据。</p>;
  if (error) {
    return (
      <p className="form-msg form-msg-error" role="alert">
        读不到账单：{error}
      </p>
    );
  }
  if (!bill) return <p className="field-hint">正在计算账单…</p>;

  const t = bill.total;
  const notes = [
    bill.fees?.count
      ? `另有转运费、税费 ${bill.fees.count} 笔，约 ¥${CNY_2DP.format(Number(bill.fees.cny))}（按付款日期，没算进上面的合计${bill.fees.uncounted ? `；${bill.fees.uncounted} 笔没有汇率` : ""}）`
      : "",
    bill.fees?.refunds
      ? `另有商家退款 ${bill.fees.refunds.count} 笔，约 ¥${CNY_2DP.format(Number(bill.fees.refunds.cny))}（按到账日期，没从上面的合计里减${bill.fees.refunds.uncounted ? `；${bill.fees.refunds.uncounted} 笔没有汇率` : ""}）`
      : "",
    t.uncounted ? `${t.uncounted} 单没算进去（缺金额或币种认不出，见下方列表）` : "",
    t.cancelledExcluded ? `已取消的 ${t.cancelledExcluded} 单不计` : "",
    t.approximate ? `${t.approximate} 单当天没有汇率（周末 / 节假日），用的是最近一天的` : "",
    t.builtin ? `${t.builtin} 单用的是内置汇率（还没联网取到历史汇率）` : "",
  ].filter(Boolean);

  function exportCsv() {
    const blob = new Blob([billToCsv(bill!)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `账单-${bill!.year}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="section bill-page bill-stitch" aria-labelledby="bill-heading">
      <h2 id="bill-heading" className="visually-hidden">
        账单
      </h2>

      <article className="bill-month-summary" aria-labelledby="bill-month-summary-title">
        <div className="bill-month-summary-main">
          <p id="bill-month-summary-title" className="bill-month-summary-label">
            本月物流费用合计（折合 CNY）
            {focusMonth ? (
              <small>
                · {focusMonth.slice(0, 4)}年{Number(focusMonth.slice(5))}月
              </small>
            ) : null}
          </p>
          <strong className="bill-month-summary-value tabular-nums">
            CNY{" "}
            {CNY_2DP.format(
              Number(monthSummary.cny) || 0,
            )}
          </strong>
          <div className="bill-month-summary-meta">
            <span>费用笔数 · {monthSummary.count} 笔</span>
            {sampleRateHint ? <span>折算汇率 · {sampleRateHint.text}</span> : <span>折算汇率 · {RATE_DAY_NOTE}</span>}
          </div>
        </div>
        {onOpenFx ? (
          <button type="button" className="btn-secondary btn-sm" onClick={onOpenFx}>
            打开汇率换算
          </button>
        ) : null}
      </article>

      <BillProfit year={bill.year} month={focusMonth} />

      {monthSummary.orders.length ? (
        <div className="settings-card bill-fee-table-card">
          <div className="settings-card-head">
            <h3>{monthLabel(focusMonth!)}费用明细</h3>
            <span className="field-hint">{monthSummary.orders.length} 笔</span>
          </div>
          <table className="bill-table bill-fee-table">
            <thead>
              <tr>
                <th>费用项目与发生日期</th>
                <th>关联运单</th>
                <th>状态</th>
                <th>原币金额</th>
                <th>折算汇率</th>
                <th>折合金额</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {monthSummary.orders.slice(0, feeN).map((o) => {
                const code = normalizeCurrency(o.currency);
                const rateDemo = o.cny?.rateSource === "builtin";
                return (
                  <tr key={o.id} data-skipped={o.skipped ? "1" : undefined}>
                    <td>
                      <span className="bill-fee-title">{o.title || "物流费用"}</span>
                      <small>
                        {o.dayRecorded ? orderDayText(o.day, true) : o.day}
                        {o.platform ? ` · ${o.platform}` : ""}
                      </small>
                    </td>
                    <td data-label="关联运单">
                      <span className="bill-fee-title">
                        {o.title}
                        {o.deleted ? <DeletedTag /> : null}
                      </span>
                      <small className="mono-track">{o.orderNo || o.id.slice(0, 12)}</small>
                    </td>
                    <td data-label="状态">
                      <BillStatus o={o} />
                    </td>
                    <td data-label="原币金额" className="tabular-nums">
                      {o.amount ? (code ? formatIn(code, o.amount) : `${o.amount} ${o.currency || ""}`) : "—"}
                    </td>
                    <td data-label="折算汇率" className="tabular-nums">
                      {o.cny ? (
                        <>
                          {o.cny.rate}
                          {rateDemo ? <small>示例</small> : o.cny.rateSource === "manual" ? <small>手动</small> : null}
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td data-label="折合金额" className="bill-fee-cny tabular-nums">
                      {o.cny ? (
                        `CNY ${CNY_2DP.format(Number(o.cny.cny))}`
                      ) : (
                        <span className="bill-skip">未计入：{SKIP_LABEL[o.skipped || "no_amount"]}</span>
                      )}
                    </td>
                    <td className="bill-fee-act">
                      <button type="button" className="bill-order-link" onClick={() => onOpenOrder(o.id)}>
                        查看详情
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <MoreRows
            total={monthSummary.orders.length}
            shown={feeN}
            onMore={() => setFeeLimit({ key: feeKey, n: feeN + BILL_ROWS_MORE })}
          />
        </div>
      ) : (
        <p className="field-hint bill-month-empty">本月还没有可折算的费用；可在下方查看全年订单或到汇率页试算。</p>
      )}

      <details className="bill-year-panel" open>
        <summary>全年汇总 · 图表与 CSV</summary>

        <div className="bill-toolbar">
          <label className="field inline">
            <span>年份</span>
            <select
              value={bill.year}
              onChange={(e) => {
                setLoading(true);
                setYear(Number(e.target.value));
                setMonth(null);
              }}
            >
              {bill.years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn-ghost btn-sm" onClick={exportCsv} disabled={!bill.orders.length}>
            导出 CSV
          </button>
          {loading ? <span className="field-hint">更新中…</span> : null}
        </div>

        <div className="settings-card bill-hero">
          <span className="bill-hero-label">{bill.year} 年合计（折合人民币）</span>
          <strong className="bill-hero-value">{formatCny(t.cny)}</strong>
          <span className="field-hint">
            {t.counted} 单 · {RATE_DAY_NOTE}
          </span>
          {notes.length ? (
            <ul className="bill-notes">
              {notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          ) : null}
        </div>

        <div className="settings-card">
          <div className="settings-card-head">
            <h3>每月花费</h3>
            {month ? (
              <button type="button" className="btn-ghost btn-sm" onClick={() => setMonth(null)}>
                看全年
              </button>
            ) : (
              <span className="field-hint">点柱子看当月订单</span>
            )}
          </div>
          <div className="bill-months" role="list" aria-label="每月花费">
            {bill.months.map((m) => {
              const v = Number(m.cny);
              const h = maxMonth ? Math.max(v ? 2 : 0, (v / maxMonth) * 100) : 0;
              const label = `${Number(m.month.slice(5))} 月`;
              const active = month === m.month;
              return (
                <button
                  key={m.month}
                  type="button"
                  role="listitem"
                  className="bill-month"
                  data-active={active ? "1" : undefined}
                  data-dim={month && !active ? "1" : undefined}
                  aria-label={`${label}：${formatCny(m.cny)}，${m.count} 单`}
                  aria-pressed={active}
                  onClick={() => setMonth(active ? null : m.month)}
                  onMouseEnter={() => setHover(m.month)}
                  onMouseLeave={() => setHover(null)}
                  onFocus={() => setHover(m.month)}
                  onBlur={() => setHover(null)}
                >
                  <span className="bill-month-plot">
                    {hover === m.month ? (
                      <span className="bill-tip" role="tooltip">
                        <b>{formatCny(m.cny)}</b>
                        <small>{m.count} 单</small>
                      </span>
                    ) : null}
                    <span className="bill-month-bar" style={{ height: `${h}%` }} />
                  </span>
                  <span className="bill-month-label">{Number(m.month.slice(5))}</span>
                </button>
              );
            })}
          </div>
          <details className="bill-table-toggle">
            <summary>按月明细表</summary>
            <table className="bill-table">
              <thead>
                <tr>
                  <th>月份</th>
                  <th>订单数</th>
                  <th>折合人民币</th>
                </tr>
              </thead>
              <tbody>
                {bill.months.map((m) => (
                  <tr key={m.month}>
                    <td>{m.month}</td>
                    <td>{m.count}</td>
                    <td>{formatCny(m.cny)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>

        <div className="bill-split">
          <div className="settings-card">
            <h3>按平台</h3>
            {bill.byPlatform.length ? (
              <ul className="bill-bars">
                {bill.byPlatform.map((p) => (
                  <li key={p.platform} title={`${p.platform}：${formatCny(p.cny)}，${p.count} 单`}>
                    <span className="bill-bar-name">{p.platform}</span>
                    <span className="bill-bar-track">
                      <span
                        className="bill-bar-fill"
                        style={{ width: `${maxPlatform ? Math.max(1, (Number(p.cny) / maxPlatform) * 100) : 0}%` }}
                      />
                    </span>
                    <span className="bill-bar-value">
                      {formatCny(p.cny)} <small>{p.count} 单</small>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="field-hint">这一年还没有带金额的订单。</p>
            )}
          </div>
          <div className="settings-card">
            <h3>按币种</h3>
            {bill.byCurrency.length ? (
              <table className="bill-table">
                <thead>
                  <tr>
                    <th>币种</th>
                    <th>原币合计</th>
                    <th>折合人民币</th>
                  </tr>
                </thead>
                <tbody>
                  {bill.byCurrency.map((c) => (
                    <tr key={c.currency}>
                      <td>
                        {c.currency} <small>{c.count} 单</small>
                      </td>
                      <td>{formatIn(c.currency, c.amount)}</td>
                      <td>{formatCny(c.cny)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="field-hint">—</p>
            )}
          </div>
        </div>

        <div className="settings-card">
          <div className="settings-card-head">
            <h3>{month ? `${Number(month.slice(5))} 月的订单` : "全年订单"}</h3>
            <span className="field-hint">{shown.length} 单</span>
          </div>
          {shown.length ? (
            <table className="bill-table bill-orders">
              <thead>
                <tr>
                  <th>日期</th>
                  <th>商品 / 平台</th>
                  <th>原价</th>
                  <th>折合人民币</th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, yearN).map((o) => {
                  const code = normalizeCurrency(o.currency);
                  return (
                    <tr key={o.id} data-skipped={o.skipped ? "1" : undefined}>
                      <td>{o.dayRecorded ? orderDayText(o.day.slice(5), true) : o.day.slice(5)}</td>
                      <td>
                        {o.deleted ? (
                          <span className="bill-fee-title">
                            {o.title}
                            <DeletedTag />
                          </span>
                        ) : (
                          <button type="button" className="bill-order-link" onClick={() => onOpenOrder(o.id)}>
                            {o.title}
                          </button>
                        )}
                        <small>
                          {o.platform}
                          {o.orderNo ? ` · ${o.orderNo}` : ""}
                        </small>
                      </td>
                      <td>{o.amount ? (code ? formatIn(code, o.amount) : `${o.amount} ${o.currency || ""}`) : "—"}</td>
                      <td>
                        {o.cny ? (
                          <>
                            {formatCny(o.cny.cny)}
                            {o.cny.rateSource !== "same" ? (
                              <small title={`1 ${code} = ${o.cny.rate} 人民币`}>
                                {rateLabel(o.cny)}
                                {o.cny.exact || o.cny.rateSource === "builtin" ? "" : "（就近）"}
                              </small>
                            ) : null}
                          </>
                        ) : (
                          <span className="bill-skip">未计入：{SKIP_LABEL[o.skipped || "no_amount"]}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : null}
          {shown.length ? (
            <MoreRows
              total={shown.length}
              shown={yearN}
              onMore={() => setYearLimit({ key: yearKey, n: yearN + BILL_ROWS_MORE })}
            />
          ) : (
            <p className="field-hint">没有订单。</p>
          )}
        </div>
      </details>
    </section>
  );
}
