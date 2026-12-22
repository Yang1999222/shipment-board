/** v3 P5 AI 回答里的表格：每行带出处，点一下打开那一笔卖出或那一件货。 */
import type { AiCite, ResultTable, TableCell } from "../../shared/contracts/aiStock.ts";
import { Profit, yuan } from "./stock/parts.tsx";

export function CiteLink({ cite, onOpen }: { cite: AiCite; onOpen: (c: AiCite) => void }) {
  return <button type="button" className="ai-cite" title={cite.text} onClick={() => onOpen(cite)}>{cite.label}</button>;
}

function Value({ kind, v }: { kind: TableCell["kind"]; v: string | number | null }) {
  if (kind === "money") return <>{yuan(v as string | null)}</>;
  if (kind === "profit") return <Profit value={v as string | null} />;
  if (v == null) return <>—</>;
  return <>{kind === "percent" ? `${v}%` : v}</>;
}

export function AiResultTable({ table: t, cites, onOpen }: { table: ResultTable; cites: readonly AiCite[]; onOpen: (c: AiCite) => void }) {
  const of = new Map(cites.map((c) => [c.label, c]));
  const align = (c: TableCell) => (c.kind === "text" ? "text" : undefined);
  const sources = t.rows.some((r) => r.cites.length);
  return (
    <figure className="ai-result">
      <div className="ai-result-scroll" tabIndex={0} role="region" aria-label={t.title}>
        <table className="aia-table">
          <caption>{t.title}</caption>
          <thead><tr>{t.columns.map((c) => <th key={c.label} scope="col" data-align={align(c)}>{c.label}</th>)}{sources ? <th scope="col" data-align="text">出处</th> : null}</tr></thead>
          <tbody>
            {t.rows.map((r, i) => (
              <tr key={i}>
                {t.columns.map((c, j) => (j === 0 ? <th key={j} scope="row">{r.cells[0] ?? "—"}</th> : <td key={j} data-align={align(c)} data-long={String(r.cells[j] ?? "").length > 16 || undefined}><Value kind={c.kind} v={r.cells[j] ?? null} /></td>))}
                {sources ? (
                  <td data-align="text" className="ai-result-cites">
                    {r.cites.map((label) => (of.has(label) ? <CiteLink key={label} cite={of.get(label)!} onOpen={onOpen} /> : null))}
                    {r.citeTotal > r.cites.length ? <small>共 {r.citeTotal} 个</small> : null}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
          {t.total ? <tfoot><tr>{t.columns.map((c, j) => (j === 0 ? <th key={j} scope="row">{t.total![0]}</th> : <td key={j} data-align={align(c)}>{t.total![j] == null ? "" : <Value kind={c.kind} v={t.total![j]!} />}</td>))}{sources ? <td /> : null}</tr></tfoot> : null}
        </table>
      </div>
      {t.more || t.notes.length ? <figcaption className="field-hint">{[t.more ? `还有 ${t.more} 行没列出来` : "", ...t.notes].filter(Boolean).join("；")}。</figcaption> : null}
    </figure>
  );
}
