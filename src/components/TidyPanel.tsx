/** 数据整理：主界面一张单子，把不准、缺的地方按顺序列出来，一项项点。都整理好了就不出现。 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { numbersOff, shownTidy, TIDY_KINDS, TIDY_NAME, tidyText, type TidyHidden, type TidyKind } from "../../shared/domain/tidy.ts";
import { fetchTidy, readTidyHidden, TIDY_KEY, writeTidyHidden } from "../lib/tidyApi.ts";

export function TidyPanel({ enabled = true, onOpen }: { enabled?: boolean; onOpen: (kind: TidyKind) => void }) {
  const q = useQuery({ queryKey: TIDY_KEY, queryFn: fetchTidy, enabled, staleTime: 60_000 });
  const [hidden, setHidden] = useState<TidyHidden>(readTidyHidden);
  const all = q.data?.items ?? [];
  const missed = q.data?.missed ?? [];
  const list = shownTidy(all, hidden);
  const put = (v: TidyHidden) => {
    setHidden(v);
    writeTidyHidden(v);
  };
  const away = all.length - list.length;
  // 收起来的只是不列，数还是不准，这句不能跟着没
  const off = numbersOff(all);
  if (!list.length && !missed.length) return away ? <p className="tidy-away">{off ? "件数和占用资金现在不准。" : null}<button type="button" className="od-link" onClick={() => put({})}>有 {away} 项数据整理先不管了，点开看看</button></p> : null;
  return (
    <section className="trade-panel tidy" aria-labelledby="tidy-title">
      <div className="od-section-head">
        <h2 id="tidy-title">数据整理</h2>
        {away ? <button type="button" className="od-link" onClick={() => put({})}>另有 {away} 项先不管了</button> : null}
      </div>
      {list.length || off ? <p className="od-muted">{numbersOff(list) ? "件数和占用资金现在不准。从第一项开始，从上往下一项项来。" : off ? `件数和占用资金现在不准：要改的那项你点了先不管，点「另有 ${away} 项先不管了」能找回来。` : "从上往下一项项来，都是看过、确认了才会改。"}</p> : null}
      <ol className="tidy-list">
        {TIDY_KINDS.map((kind) => {
          if (missed.includes(kind)) {
            return (
              <li key={kind}>
                <span className="tidy-text"><strong>{TIDY_NAME[kind]}</strong><small className="form-msg-warn">这一项没数出来，稍后再试</small></span>
                <span className="tidy-act"><button type="button" className="btn-secondary btn-sm" disabled={q.isFetching} aria-label={`${TIDY_NAME[kind]}，再试一次`} onClick={() => void q.refetch()}>{q.isFetching ? "在数…" : "再试一次"}</button></span>
              </li>
            );
          }
          const n = list.findIndex((x) => x.kind === kind);
          const i = list[n];
          if (!i) return null;
          const t = tidyText(i);
          return (
            <li key={i.kind}>
              <span className="tidy-text"><strong>{t.title}</strong><small>{t.why}</small></span>
              <span className="tidy-act">
                <button type="button" className={n ? "btn-secondary btn-sm" : "btn-primary btn-sm"} onClick={() => onOpen(i.kind)}>{t.action}</button>
                <button type="button" className="btn-ghost btn-sm" aria-label={`${t.title}，先不管`} onClick={() => put({ ...hidden, [i.kind]: i.total })}>先不管</button>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
