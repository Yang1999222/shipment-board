import { useRef } from "react";
import type { BoardViewId } from "../lib/boardNav.ts";
import { goToCard } from "../lib/goToCard.ts";
import { OPS_CARD, presetTools, type ToolsTarget } from "../lib/toolsNav.ts";

/** 首页「工作待办」下面的「录入与运维」（v3.18.0，用户要的）：点了直接到要填的地方。拉邮件在上面的同步栏，这里不再放。 */
export function HomeQuickEntry({ apiOnline, onOpenView }: { apiOnline: boolean; onOpenView: (view: BoardViewId, opts?: { top?: boolean }) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const go = (target: ToolsTarget) => {
    presetTools(target);
    onOpenView("tools");
  };
  return (
    <section className="trade-panel" aria-labelledby="home-quick-title">
      <div className="od-section-head"><h2 id="home-quick-title">录入与运维</h2><button type="button" className="od-link" onClick={() => onOpenView("tools")}>打开整页</button></div>
      <div className="home-quick">
        <button type="button" className="btn-primary" onClick={() => go({ form: "manual" })}>新建运单记录</button>
        <button type="button" className="btn-secondary" disabled={!apiOnline} title="转运商对账表、采购清单，CSV 或 XLSX" onClick={() => picker.current?.click()}>导入表格</button>
        <button type="button" className="btn-secondary" onClick={() => go({ form: "import" })}>粘贴邮件文本</button>
        <button
          type="button"
          className="btn-secondary"
          title="重刷轨迹、备份、拆箱、分摊、导出"
          onClick={() => {
            // 不重新打开那一页，正填着的还在；也不回到上次看的位置，不然盖掉下面这一滚
            onOpenView("tools", { top: true });
            goToCard(OPS_CARD);
          }}
        >
          运维工具
        </button>
      </div>
      <input
        ref={picker}
        type="file"
        accept=".csv,.xlsx,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        aria-label="选择要导入的表格"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) go({ file });
        }}
      />
    </section>
  );
}
