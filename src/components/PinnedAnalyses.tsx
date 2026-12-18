/**
 * v2.60.0 主界面「AI 分析 · 已固定」：AI 分析页里点「固定到看板」的回答快照。
 * 只是当时的结果，不会自己重新跑（AI 只在你需要时用）；要最新的到 AI 分析页重新生成。
 */
import { useEffect, useState } from "react";
import { AnalysisView } from "./AnalysisView.tsx";
import { loadPins, PINS_EVENT, savePins, type PinnedAnalysis } from "../lib/aiAnalysis.ts";

const mdHm = (iso: string) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(5, 16).replace("T", " ");

/** 去掉 **粗体**、`代码` 记号，最多 160 字 */
const plain = (t: string) => {
  const s = t.replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim();
  return s.length > 160 ? `${s.slice(0, 160)}…` : s;
};

export function PinnedAnalyses({ onOpen }: { onOpen?: () => void }) {
  const [pins, setPins] = useState<PinnedAnalysis[]>(() => loadPins());
  useEffect(() => {
    const sync = () => setPins(loadPins());
    window.addEventListener(PINS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PINS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  if (!pins.length) return null;
  return (
    <section className="aia-pins" aria-labelledby="aia-pins-h">
      <header>
        <h3 id="aia-pins-h">AI 分析 · 已固定</h3>
        <span className="field-hint">固定时的结果，不会自动更新</span>
        {onOpen ? (
          <button type="button" className="ai-link" onClick={onOpen}>
            打开 AI 分析 ›
          </button>
        ) : null}
      </header>
      <div className="aia-pins-list">
        {pins.map((p) => (
          <article key={p.id} className="aia-pin" aria-label={p.title}>
            <div className="aia-pin-head">
              <strong>{p.title}</strong>
              <button type="button" className="aia-session-del" aria-label={`取消固定 ${p.title}`} title="取消固定" onClick={() => setPins(savePins(pins.filter((x) => x.id !== p.id)))}>
                ×
              </button>
            </div>
            {p.data ? <AnalysisView data={p.data} compact /> : null}
            <p className="aia-pin-text">{plain(p.text)}</p>
            <p className="field-hint">固定于 {mdHm(p.at)}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
