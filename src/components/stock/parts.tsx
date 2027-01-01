/** 进销存页面共用的小部件：金额、状态、日期来源、缩略图、抽屉外壳。 */
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { ArrivalDate, StockUnitView } from "../../../shared/contracts/stock.ts";
import { STOCK_STATUS_LABEL } from "../../../shared/domain/stock.ts";
import { SALE_STATUS_LABEL, type SaleStatus } from "../../../shared/domain/costing.ts";
import { overdueText } from "../../../shared/domain/arrival.ts";
import { dialogOpen } from "../../lib/dialogOpen.ts";
import { stockLight } from "../../lib/stockLight.ts";
import { StatusLight } from "../StatusLight.tsx";
import { dayInYear } from "../../lib/shanghaiTime.ts";

const fmt = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** 人民币金额；null = 不知道，写「—」不写 0。 */
export function yuan(v: string | null | undefined): string {
  if (v == null) return "—";
  const n = Number(v);
  return `${n < 0 ? "−" : ""}¥${fmt.format(Math.abs(n))}`;
}

export function Profit({ value }: { value: string | null | undefined }) {
  return <span className="trade-profit" data-tone={!Number(value) ? undefined : Number(value) < 0 ? "loss" : "gain"}>{yuan(value)}</span>;
}

/** 买入价（原币）。日元、韩元没有小数：整单的钱分到每一件会除出零头，四舍五入。 */
export const paidText = (u: StockUnitView) => (u.paid ? `${Number(u.paid.amount).toLocaleString("zh-CN", { maximumFractionDigits: ["JPY", "KRW"].includes(u.paid.currency) ? 0 : 2 })} ${u.paid.currency}` : null);

/** 这一件的成本；没填写「未填」，不写 0。帮手的数据里没有这一项，什么都不显示。 */
export function Cost({ u }: { u: StockUnitView }) {
  if (!u.cost) return null;
  if (u.cost.total == null) return <span className="trade-missing">未填</span>;
  return <span title={u.cost.approx ? "旧货按登记的采购金额算，有笔费用当天没有汇率，或没写价、按同名那件的标价算" : undefined}>{u.cost.approx ? "约 " : ""}{yuan(u.cost.total)}</span>;
}
const SOURCE: Record<string, [string, string]> = {
  manual: ["手", "你手动定的"],
  mail: ["邮", "邮件里写的"],
  track: ["实", "轨迹里实际发生的"],
  estimate: ["估", "按以往签收的天数估的"],
};
/** 「原定 12月10日，已过 3 天」：窄了只在逗号后面换行，不把日期拆开 */
function OverdueText({ text }: { text: string }) {
  const at = text.indexOf("，") + 1;
  return <><span>{text.slice(0, at)}</span><span>{text.slice(at)}</span></>;
}

export function DateTag({ date, label }: { date: ArrivalDate; label?: boolean }) {
  const name = date.kind === "warehouse" ? "到仓" : "到手";
  const src = date.source ? SOURCE[date.source] : null;
  return (
    <span className="trade-date" data-actual={date.actual || undefined} data-overdue={date.overdue || undefined}>
      {label ? <em>{name}</em> : null}
      {date.day ? <time dateTime={date.day}>{date.overdue ? <OverdueText text={overdueText(date.day, date.overdue, date.source === "estimate")} /> : dayInYear(date.day)}</time> : <span className="trade-none">未知</span>}
      {src ? <i data-source={date.source} title={`${name}日期：${src[1]}`}>{src[0]}</i> : null}
    </span>
  );
}

export function StatusChip({ unit }: { unit: Pick<StockUnitView, "status" | "needsCheck" | "surplus" | "unsold" | "listedDays" | "place"> }) {
  return (
    <span className="trade-chips">
      <span className="trade-chip" data-status={unit.status}>{STOCK_STATUS_LABEL[unit.status]}</span>
      {unit.needsCheck ? <span className="trade-chip" data-tone="warn">需验货</span> : null}
      {unit.unsold ? <span className="trade-chip" data-tone="warn">压货 {unit.listedDays} 天</span> : null}
      {unit.surplus ? <span className="trade-chip" data-tone="danger" title="订单已取消，或商品数量改少了，但这件已经上架、卖出过，或单独记过费用">订单里没有了</span> : null}
    </span>
  );
}

/** 物流状态：灯 + 走到哪一步 + 停更。停更时整个标签是红的。 */
export function LogisticsState({ unit, now }: { unit: StockUnitView; now: number }) {
  const light = stockLight(unit, now);
  const tone = light.color === "red" ? "danger" : light.color === "yellow" ? "warn" : undefined;
  return (
    <span className="pk-state">
      <StatusLight light={light} />
      <span className="trade-chip" data-tone={tone}>{light.text}</span>
    </span>
  );
}

export function SaleChip({ status, shipped }: { status: SaleStatus; shipped: boolean }) {
  return <span className="trade-chip" data-sale={status} data-tone={status === "expected" && !shipped ? "warn" : undefined}>{status === "expected" && !shipped ? "待发货" : SALE_STATUS_LABEL[status]}</span>;
}

export function Thumb({ src, name }: { src: string | null; name: string }) {
  return src ? <img className="trade-thumb" src={src} alt="" loading="lazy" /> : <span className="trade-thumb" aria-hidden="true">{name.trim().slice(0, 1) || "?"}</span>;
}

/** 屏幕窄于 720px（手机）。 */
export function useNarrow(): boolean {
  return useSyncExternalStore(
    (on) => {
      const m = window.matchMedia("(max-width: 720px)");
      m.addEventListener("change", on);
      return () => m.removeEventListener("change", on);
    },
    () => window.matchMedia("(max-width: 720px)").matches,
    () => false,
  );
}

/**
 * 右侧抽屉（手机上是全屏，底部按钮固定）。Esc 关闭，关掉后焦点回到原处。
 * error：没存上的原因，写在底部按钮上面——内容很长时放在正文末尾会落在屏幕外。
 */
export function Drawer({ title, sub, onClose, children, foot, busy, error }: { title: ReactNode; sub?: ReactNode; onClose: () => void; children: ReactNode; foot?: ReactNode; busy?: boolean; error?: string }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = busy ? () => {} : onClose;
  });
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !dialogOpen(".confirm-backdrop")) close.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, []);
  return (
    <div className="od-layer" role="presentation">
      <button type="button" className="od-backdrop" aria-label="关闭" tabIndex={-1} onClick={() => close.current()} />
      <aside className="od-drawer trade-drawer" role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
        <header className="od-head">
          <div className="od-head-line">
            <h2>{title}</h2>
            <button ref={closeRef} type="button" className="od-close" aria-label="关闭" onClick={() => close.current()}>×</button>
          </div>
          {sub ? <div className="od-head-meta">{sub}</div> : null}
        </header>
        <div className="od-body">{children}</div>
        {foot || error ? (
          <footer className="od-foot">
            {error ? <p className="form-msg form-msg-error sell-error" role="alert">{error}</p> : null}
            {foot}
          </footer>
        ) : null}
      </aside>
    </div>
  );
}
