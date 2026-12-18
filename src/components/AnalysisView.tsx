/** v2.60.0 AI 分析：统计表格 + 趋势柱状图（分析页和主界面「已固定」共用；数字来自服务端统计）。 */
import { GROUP_LABEL, cnyInt, share, trendBars, type AnalysisData } from "../lib/aiAnalysis.ts";

export function AnalysisView({ data, compact = false }: { data: AnalysisData; compact?: boolean }) {
  const bars = trendBars(data);
  const money = data.amounts;
  const totalCny = data.total.cny ?? 0;
  return (
    <div className="aia-data" data-compact={compact || undefined}>
      <table className="aia-table">
        <caption>
          最近 {data.days} 天 · 按{GROUP_LABEL[data.groupBy]}
        </caption>
        <thead>
          <tr>
            <th scope="col">{GROUP_LABEL[data.groupBy]}</th>
            <th scope="col">单数</th>
            {compact ? null : <th scope="col">包裹</th>}
            {money ? <th scope="col">金额 CNY</th> : null}
            {money && !compact ? <th scope="col">占比</th> : null}
          </tr>
        </thead>
        <tbody>
          {data.rows.length ? (
            data.rows.map((r) => (
              <tr key={r.label}>
                <th scope="row">{r.label}</th>
                <td className="tabular-nums">{r.orders} 单</td>
                {compact ? null : <td className="tabular-nums">{r.packages}</td>}
                {money ? <td className="tabular-nums">{r.cny === null ? "—" : cnyInt(r.cny)}</td> : null}
                {money && !compact ? <td className="tabular-nums">{share(r.cny ?? 0, totalCny)}</td> : null}
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={5} className="field-hint">
                这段时间没有订单
              </td>
            </tr>
          )}
        </tbody>
        {data.rows.length ? (
          <tfoot>
            <tr>
              <th scope="row">合计</th>
              <td className="tabular-nums">{data.total.orders} 单</td>
              {compact ? null : <td className="tabular-nums">{data.total.packages}</td>}
              {money ? <td className="tabular-nums">{cnyInt(totalCny)}</td> : null}
              {money && !compact ? <td /> : null}
            </tr>
          </tfoot>
        ) : null}
      </table>
      {money && data.total.uncounted ? <p className="field-hint">另有 {data.total.uncounted} 单没填金额或没有当天汇率，没算进金额。</p> : null}
      {!money ? <p className="field-hint">隐私设置不允许把金额发给 AI，只统计单数（设置 · AI 模型 · 隐私与脱敏）。</p> : null}
      {bars.length && data.total.orders ? (
        <figure className="aia-trend">
          <figcaption>
            按{data.trend.unit === "week" ? "周" : "月"}{money ? "支出" : "单数"}趋势{money ? "（CNY）" : ""}
          </figcaption>
          <div className="aia-bars" role="img" aria-label={bars.map((b) => `${b.label}（${b.range}）${b.text}`).join("，")}>
            {bars.map((b) => (
              <div key={b.label} className="aia-bar" title={`${b.label}（${b.range}）${b.text}`}>
                <span className="aia-bar-val tabular-nums">{b.text}</span>
                <span className="aia-bar-col" style={{ height: `${Math.max(2, Math.round(b.ratio * 100))}%` }} />
                <span className="aia-bar-label">{b.label}</span>
              </div>
            ))}
          </div>
        </figure>
      ) : null}
    </div>
  );
}
