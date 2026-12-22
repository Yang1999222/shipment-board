/**
 * v3 P5 每日 / 每周小结（需求 R5.1）。首页和「AI 助手 · 生意建议」共用。
 * 数字由看板算好；AI 没写成的那份标「由规则生成」。帮手的首页不要放这张卡（接口也会拒绝）。
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { SummaryKind, SummaryView } from "../../shared/contracts/aiStock.ts";
import { modelLabel } from "../lib/aiCatalog.ts";
import { fetchSummaries, regenerateSummary, SUMMARIES_KEY } from "../lib/aiStockApi.ts";
import { shanghaiMinute } from "../lib/shanghaiTime.ts";
import { TODAY_KEY } from "../lib/stockApi.ts";

const NAME: Record<SummaryKind, string> = { daily: "今日小结", weekly: "每周小结" };
/** 规则版正文最后一行写着原因；卡片上已经有标签，不重复。 */
const bodyOf = (s: SummaryView) => (s.model ? s.content : s.content.replace(/\n（由规则生成：[^\n]*）$/, ""));

export function AiSummaryCard({ notify, onOpenUnit, onOpenShipment, enabled = true }: {
  notify: (text: string, tone?: "error") => void;
  /** 点压货的那件：打开库存抽屉 */
  onOpenUnit?: (unitId: string) => void;
  onOpenShipment?: (orderId: string, packageId: string) => void;
  /** 服务端离线时不读 */
  enabled?: boolean;
}) {
  const client = useQueryClient();
  const q = useQuery({ queryKey: SUMMARIES_KEY, queryFn: fetchSummaries, staleTime: 60_000, refetchInterval: 10 * 60_000, enabled });
  const [kind, setKind] = useState<SummaryKind>("daily");
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try {
      const s = await regenerateSummary(kind);
      await client.invalidateQueries({ queryKey: SUMMARIES_KEY });
      void client.invalidateQueries({ queryKey: TODAY_KEY });
      notify(s.model ? "小结已重新生成" : `小结由规则生成：${s.reason ?? ""}`);
    } catch (e) {
      notify((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  const s = q.data?.[kind];
  return (
    <section className="trade-panel ai-summary" aria-label="小结">
      <header className="od-section-head">
        <div className="wh-seg" role="group" aria-label="看哪份小结">
          {(["daily", "weekly"] as const).map((k) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{NAME[k]}</button>)}
        </div>
        <button type="button" className="od-link" disabled={busy || !enabled} onClick={() => void make()}>{busy ? "生成中…" : s ? "重新生成" : "现在生成"}</button>
      </header>
      {q.error ? <p className="form-msg form-msg-error">{(q.error as Error).message}</p> : null}
      {s ? <SummaryBody s={s} onOpenUnit={onOpenUnit} onOpenShipment={onOpenShipment} /> : q.data ? <p className="field-hint">{q.data.enabled[kind] ? (kind === "daily" ? "还没有小结，每天早上 8 点以后自动写。" : "还没有小结，每周一早上 8 点以后自动写。") : "自动写小结已在「设置 · AI 模型」里关掉，可以手动生成。"}</p> : q.isLoading ? <p className="field-hint">读取中…</p> : null}
    </section>
  );
}

export function SummaryBody({ s, onOpenUnit, onOpenShipment }: { s: SummaryView; onOpenUnit?: (unitId: string) => void; onOpenShipment?: (orderId: string, packageId: string) => void }) {
  const f = s.facts;
  const units = onOpenUnit ? (f?.unsold.top ?? []) : [];
  const parcels = onOpenShipment ? (f?.logistics.top ?? []).filter((x) => x.orderId) : [];
  return (
    <>
      <p className="ai-summary-text">{bodyOf(s)}</p>
      {units.length || parcels.length ? (
        <ul className="ai-summary-links" aria-label="小结里提到的">
          {units.map((u) => <li key={u.unitId}><button type="button" className="ai-chip" onClick={() => onOpenUnit!(u.unitId)}>{u.title} · 上架 {u.days} 天</button></li>)}
          {parcels.map((x) => <li key={x.packageId}><button type="button" className="ai-chip" onClick={() => onOpenShipment!(x.orderId!, x.packageId)}>{x.title} · {x.days} 天没更新</button></li>)}
        </ul>
      ) : null}
      <p className="field-hint">
        {s.kind === "daily" ? s.period : f ? `${f.from} 到 ${f.to}` : s.period} · {shanghaiMinute(Date.parse(s.createdAt)).slice(5)} 生成
        <span className="ai-tag" title={s.reason ?? undefined}>{s.model ? modelLabel(s.model) : `由规则生成${s.reason ? `：${s.reason}` : ""}`}</span>
      </p>
    </>
  );
}
