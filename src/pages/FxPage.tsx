import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { ConfirmedOrderInput } from "../components/AddOrderPanel.tsx";
import { CopyButton } from "../components/CopyButton.tsx";
import { FxCalculator, type FxHint } from "../components/FxCalculator.tsx";
import { FxOrderPicker } from "../components/FxOrderPicker.tsx";
import { setServerOrderFxRate, type ApiOrder } from "../lib/ordersApi.ts";
import { buildOrderPickIndex, trimAmount, type OrderPickEntry } from "../lib/orderPick.ts";
import { fetchFxRates, refreshFxRates, type FxRatesView } from "../lib/fxApi.ts";
import {
  ADJUSTMENT_CHIPS,
  CURRENCIES,
  evaluateAmount,
  formatPlain,
  insertPasted,
  placeOf,
  readPrice,
  splitCurrencyInput,
  toggleSign,
  DEFAULT_TARGETS,
  computeFx,
  currencyInfo,
  feeRate,
  formatIn,
  keyToCalcKey,
} from "../lib/fxCalc.ts";
import { cnyPerUnit, type RateSnapshot } from "../fx/core/fx/index.ts";
import type { Adjustment } from "../fx/core/pricing/index.ts";
import { REGION_RULES, computeRefund } from "../fx/core/rules/index.ts";
import {
  HISTORY_KEY,
  addHistory,
  historyTime,
  parseHistory,
  removeHistory,
  type FxHistoryEntry,
} from "../lib/fxHistory.ts";
import { formatMoney, mul, roundTo } from "../fx/core/money/index.ts";
import { dialogOpen } from "../lib/dialogOpen.ts";
import { goToCard } from "../lib/goToCard.ts";

const PREFS_KEY = "fx.calc.v1";
const QUICK_CODES = ["USD", "EUR", "GBP", "JPY"] as const;

/** Stitch mock demo rates (1 unit → CNY). Used only when a live quote is missing. */
const DEMO_CNY_RATES: Record<(typeof QUICK_CODES)[number], string> = {
  USD: "7.0000",
  EUR: "7.6500",
  GBP: "9.1200",
  JPY: "0.0475",
};

type Prefs = { from: string; /** 计算器下面那一行换算成哪种（v3.12.0） */ to: string; targets: string[]; feePercent: string };

/** 没选过的：外币换人民币，人民币换日元 */
const usualTo = (from: string) => (from === "CNY" ? "JPY" : "CNY");

function loadPrefs(): Prefs {
  const fallback: Prefs = { from: "USD", to: "CNY", targets: DEFAULT_TARGETS, feePercent: "" };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || "null") as Partial<Prefs> | null;
    if (!raw) return fallback;
    const known = new Set(CURRENCIES.map((c) => c.code));
    const targets = Array.isArray(raw.targets) ? raw.targets.filter((c) => known.has(c)) : [];
    const from = typeof raw.from === "string" && known.has(raw.from) ? raw.from : fallback.from;
    return {
      from,
      to: typeof raw.to === "string" && known.has(raw.to) && raw.to !== from ? raw.to : usualTo(from),
      targets: targets.length ? targets : fallback.targets,
      feePercent: typeof raw.feePercent === "string" ? raw.feePercent : "",
    };
  } catch {
    return fallback;
  }
}

const SOURCE_LABEL: Record<FxRatesView["source"], string> = {
  live: "今日汇率",
  cache: "上次保存的汇率",
  builtin: "内置示例汇率",
};

/** 鼠标用户点键后把焦点放回显示屏，可以接着打字；触屏不聚焦，免得弹出系统键盘。 */
function finePointer(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(pointer: fine)").matches === true;
}

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

function formatRate(value: string, digits = 4): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return formatMoney(roundTo(value, digits), digits, { minimumFractionDigits: digits });
}

function unitToCny(
  snapshot: RateSnapshot | null,
  code: string,
): { rate: string; demo: boolean } {
  if (snapshot?.rates[code] && snapshot.rates.CNY) {
    try {
      return { rate: cnyPerUnit(snapshot, code), demo: snapshot.source === "builtin" };
    } catch {
      /* fall through */
    }
  }
  const demo = DEMO_CNY_RATES[code as (typeof QUICK_CODES)[number]];
  return { rate: demo || "—", demo: true };
}

/** 汇率: Stitch quick convert + folded advanced calculator. */
export function FxPage({
  apiOnline,
  orders = [],
  onOrdersChanged,
  onCreateOrder,
  onOpenBill,
}: {
  apiOnline: boolean;
  /** 服务端订单（关联订单用，v2.3.0）。 */
  orders?: ApiOrder[];
  onOrdersChanged?: () => Promise<unknown> | void;
  onCreateOrder: (input: ConfirmedOrderInput) => Promise<{ ok: boolean; message: string } | void> | void;
  onOpenBill: () => void;
}) {
  const [view, setView] = useState<FxRatesView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [expr, setExpr] = useState("");
  const [adjustments, setAdjustments] = useState<Adjustment[]>([]);
  const [region, setRegion] = useState("JP");
  const [adding, setAdding] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [lit, setLit] = useState<string | null>(null);
  const pressRef = useRef<(key: string) => void>(() => {});
  /** v2.12.0：「JP¥5,205」这种带币种的金额，认出来后的提示。 */
  const [detectHint, setDetectHint] = useState<FxHint | null>(null);
  /** v3.12.0 刚按过「=」的那道算式：留在数字上面，再敲数字就是新的一笔。空的是还在算。 */
  const [done, setDone] = useState("");
  /** 刚对调过：没改数字又对调回来，放回原来的，不因为四舍五入差几分 */
  const swapped = useRef<{ shown: string; expr: string; from: string; to: string } | null>(null);
  const pasteRef = useRef<(raw: string, at?: [number, number]) => boolean>(() => false);
  const [history, setHistory] = useState<FxHistoryEntry[]>(() => parseHistory(localStorage.getItem(HISTORY_KEY)));
  // 关联订单（v2.3.0）：只存 id，订单刷新后从新列表里取，锁定状态随之更新。
  const pickIndex = useMemo(() => buildOrderPickIndex(orders), [orders]);
  const [linkedId, setLinkedId] = useState<string | null>(null);
  const linked = useMemo(
    () => (linkedId ? pickIndex.find((e) => e.order.id === linkedId) || null : null),
    [linkedId, pickIndex],
  );
  const [lockMsg, setLockMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [locking, setLocking] = useState(false);

  useEffect(() => {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  }, [history]);

  useEffect(() => {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }, [prefs]);

  useEffect(() => {
    if (!apiOnline) return;
    let cancelled = false;
    fetchFxRates()
      .then((v) => !cancelled && (setView(v), setLoadError("")))
      .catch((err) => !cancelled && setLoadError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [apiOnline]);

  const snapshot = useMemo<RateSnapshot | null>(
    () => (view ? { base: "USD", rates: view.rates, source: view.source, fetchedAt: view.fetchedAt } : null),
    [view],
  );

  const fromRate = useMemo(() => unitToCny(snapshot, prefs.from), [snapshot, prefs.from]);

  const quickPairs = useMemo(
    () =>
      QUICK_CODES.map((code) => {
        const info = currencyInfo(code);
        const { rate, demo } = unitToCny(snapshot, code);
        return { code, info, rate, demo };
      }),
    [snapshot],
  );

  const result = useMemo(
    () =>
      snapshot
        ? computeFx({ expr, from: prefs.from, targets: prefs.targets, adjustments, snapshot, feePercent: prefs.feePercent, allowNegative: true })
        : null,
    [snapshot, expr, prefs, adjustments],
  );
  const minus = result?.ok === true && Number(result.final) < 0;
  /** 计算器下面那一行 */
  const out = useMemo(() => {
    if (!snapshot || !result?.ok) return null;
    const r = computeFx({ expr: result.final, from: prefs.from, targets: [prefs.to], adjustments: [], snapshot, allowNegative: true });
    return r.ok ? (r.rows[0]?.value ?? null) : null;
  }, [snapshot, result, prefs.from, prefs.to]);

  const quickCny = useMemo(() => {
    const raw = expr.trim();
    if (!raw || fromRate.rate === "—") return null;
    try {
      if (snapshot && snapshot.rates[prefs.from] && snapshot.rates.CNY && !fromRate.demo) {
        const computed = computeFx({
          expr,
          from: prefs.from,
          targets: ["CNY"],
          adjustments: [],
          snapshot,
        });
        if (computed.ok) {
          const row = computed.rows.find((r) => r.code === "CNY");
          return row?.value ?? (prefs.from === "CNY" ? computed.final : null);
        }
        return null;
      }
      // 示例汇率：「5,205」「1980×3」也照样算（以前只认纯数字）。
      const entered = evaluateAmount(raw);
      if (entered == null) return null;
      return roundTo(mul(entered, fromRate.rate), 2);
    } catch {
      return null;
    }
  }, [expr, fromRate, snapshot, prefs.from]);

  const feeOk = feeRate(prefs.feePercent) !== null;
  const rule = REGION_RULES[region];
  const refund =
    result?.ok && !minus && rule && rule.refundMode !== "none" && rule.currency === prefs.from
      ? computeRefund(result.final, rule)
      : null;

  /** 换原币种：和下面那一行撞上了，下面的换成原来的。toCny：贴的是外币价格，多半是想看合多少人民币 */
  function setFrom(code: string, toCny = false) {
    setPrefs((p) => (code === p.from ? p : { ...p, from: code, to: p.to === code || (toCny && p.from === "CNY") ? p.from : p.to }));
    setAdjustments([]);
  }

  function setTo(code: string) {
    setPrefs((p) => (code === p.from ? { ...p, from: p.to, to: code } : { ...p, to: code }));
    if (code === prefs.from) setAdjustments([]);
  }

  function pickOrder(e: OrderPickEntry | null) {
    setLockMsg(null);
    setLinkedId(e?.order.id ?? null);
    if (!e) return;
    setFrom(e.currency, true);
    setExpr(trimAmount(e.order.amount));
    setDone("");
  }

  /** 把当前采用的汇率锁到关联订单上（null 清除）；账单这单改用它。 */
  async function lockRate(rate: string | null) {
    if (!linked) return;
    setLocking(true);
    setLockMsg(null);
    const res = await setServerOrderFxRate(linked.order.id, rate).catch((e: Error): Awaited<ReturnType<typeof setServerOrderFxRate>> => ({ ok: false, message: e.message }));
    setLocking(false);
    if (!res.ok) {
      setLockMsg({ ok: false, text: res.message || "写入失败" });
      return;
    }
    const amount = trimAmount(linked.order.amount);
    setLockMsg(
      rate
        ? {
            ok: true,
            text: `已将 CNY ${formatMoney(roundTo(mul(amount, rate), 2), 2, { minimumFractionDigits: 2 })} 写入 ${linked.title}${linked.order.orderNo ? `（${linked.order.orderNo}）` : ""}的账单`,
          }
        : { ok: true, text: "已清除锁定汇率，账单恢复按订单日期自动折算" },
    );
    await onOrdersChanged?.();
  }

  /** 「=」：把算式收成结果（折扣/税另算，不受影响）。算式有错时不动，提示行会说明。 */
  function equals() {
    if (!result?.ok || !snapshot) return;
    const cny =
      prefs.from === "CNY"
        ? undefined
        : (() => {
            const c = computeFx({ expr: result.final, from: prefs.from, targets: ["CNY"], adjustments: [], snapshot });
            return c.ok ? c.rows[0]?.value : undefined;
          })();
    setHistory((h) =>
      addHistory(h, {
        expr: expr.trim(),
        from: prefs.from,
        adjustments,
        steps: result.steps,
        entered: result.entered,
        final: result.final,
        cny,
      }),
    );
    const value = roundTo(result.entered, 6).replace(/^-/, "−");
    setExpr(value);
    setDone(value === expr.trim() ? " " : expr.trim());
  }

  /** 上下对调：下面那个数变成要换算的 */
  function swap() {
    const back = swapped.current;
    if (back && back.shown === expr && back.from === prefs.to && back.to === prefs.from) setExpr(back.expr);
    else if (out != null) {
      const shown = roundTo(out, currencyInfo(prefs.to).decimals).replace(/^-/, "−");
      swapped.current = { shown, expr: adjustments.length && result?.ok ? roundTo(result.final, 6) : expr, from: prefs.from, to: prefs.to };
      setExpr(shown);
    }
    setPrefs((p) => ({ ...p, from: p.to, to: p.from }));
    setAdjustments([]);
    setDetectHint(null);
    setDone(" ");
  }

  /** 点历史里的一条：算式、币种、折扣都回到计算器。 */
  function restore(e: FxHistoryEntry) {
    if (view?.rates[e.from]) setFrom(e.from);
    setExpr(e.expr);
    setDone("");
    setAdjustments(e.adjustments);
    if (finePointer()) inputRef.current?.focus();
  }

  const usable = (code: string) => Boolean(view?.rates[code]);
  const nameOf = (code: string) => `${currencyInfo(code).name}（${code === "EUR" ? "德国、法国等" : placeOf(code)}）`;

  /** 金额里写了币种：有汇率的就切过去，写明认出来的是哪国的钱；other 是猜的时候另一个可能。 */
  function adoptCurrency(code: string, other: string | null = null) {
    if (!usable(code) && !DEMO_CNY_RATES[code as (typeof QUICK_CODES)[number]]) {
      setDetectHint({ text: `认出是${nameOf(code)}，但现在没有它的汇率，币种没改。` });
      return;
    }
    setFrom(code, true);
    setDetectHint({ text: other ? `「¥」日元和人民币都用，先按${currencyInfo(code).name}算` : `认出是${nameOf(code)}`, other });
  }

  /** 输入框里敲的字：带了「JP¥」「US$」「円」这些就认币种，并把标记去掉。 */
  function typeExpr(value: string) {
    setDone("");
    const hit = splitCurrencyInput(value);
    if (!hit) {
      setExpr(value);
      return;
    }
    if (hit.code) adoptCurrency(hit.code);
    else if (prefs.from !== "JPY" && prefs.from !== "CNY") adoptCurrency("JPY", "CNY");
    setExpr(hit.expr);
  }

  /** 粘贴：取价格，顺便认币种。at = 输入框里的选区，没有就接在后面。 */
  function pasteAmount(raw: string, at: [number, number] = [expr.length, expr.length]): boolean {
    const hit = readPrice(raw, prefs.from);
    if (!hit) {
      if (raw.trim()) setDetectHint({ text: "粘贴的内容里没有金额" });
      return false;
    }
    const next = insertPasted(expr, hit.expr, at, Boolean(done));
    if (!hit.code) setDetectHint({ text: `没写是哪种货币，按${currencyInfo(prefs.from).name}算` });
    // 接在算式里的（「100 + 粘贴的」）：前面的数是现在这种货币的，不能跟着换
    else if (next !== hit.expr && hit.code !== prefs.from) setDetectHint({ text: `粘贴的是${currencyInfo(hit.code).name}，前面的是${currencyInfo(prefs.from).name}，币种没改` });
    else adoptCurrency(hit.code, hit.other);
    setExpr(next);
    setDone("");
    return true;
  }

  async function readClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (!pasteAmount(text) && !text.trim()) setDetectHint({ text: "剪贴板是空的" });
    } catch {
      setDetectHint({ text: "浏览器没让读剪贴板，直接按 Ctrl+V 就行" });
    }
    if (finePointer()) inputRef.current?.focus();
  }

  function press(key: string) {
    if (key === "C") {
      setExpr("");
      setAdjustments([]);
      setDetectHint(null);
      setDone("");
    } else if (key === "=") equals();
    else {
      // 刚算完，再敲数字是新的一笔；敲运算符接着算
      const fresh = Boolean(done) && /[\d.(]/.test(key);
      setDone("");
      if (key === "⌫") setExpr((e) => e.slice(0, -1));
      else if (key === "±") setExpr(toggleSign);
      else setExpr((e) => (fresh ? key : e + key));
    }
    if (finePointer()) inputRef.current?.focus();
  }

  /** 光标在格子里时敲的键：回车、等号、Esc，和刚算完以后的数字；别的让格子自己收 */
  function typedKey(key: string): boolean {
    if (key === "Enter" || key === "=") equals();
    else if (key === "Escape") press("C");
    else if (done && /^[\d.(]$/.test(key)) press(key);
    else return false;
    return true;
  }

  useEffect(() => {
    pressRef.current = press;
    pasteRef.current = pasteAmount;
  });

  // 键盘输入：页面上没在别的输入框里打字时，直接敲键盘就按对应的计算器键，并让那个键亮一下。
  useEffect(() => {
    let timer: number | undefined;
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (dialogOpen()) return;
      const k = keyToCalcKey(e.key, e.code, e.shiftKey);
      if (!k) return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      // 刚选完币种，光标还停在下拉框上：数字和运算符照样进计算器；回车、退格、Esc 留给下拉框。
      if (t?.tagName === "SELECT") {
        if (k === "=" || k === "⌫" || k === "C") return;
      } else if (isTypingTarget(t)) return;
      // 光标在按钮 / 链接上按回车：照常点那个按钮，不当「=」。
      if (e.key === "Enter" && t?.closest("button, a, summary")) return;
      e.preventDefault();
      pressRef.current(k);
      setLit(k);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setLit(null), 140);
    }
    function onPaste(e: ClipboardEvent) {
      if (isTypingTarget(e.target)) return;
      if (pasteRef.current(e.clipboardData?.getData("text") ?? "")) e.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("paste", onPaste);
      window.clearTimeout(timer);
    };
  }, []);

  async function refresh() {
    setRefreshing(true);
    setRefreshMsg(null);
    try {
      const v = await refreshFxRates();
      setView(v);
      setRefreshMsg({ ok: v.ok, text: v.message || (v.ok ? "已更新" : "刷新失败") });
    } catch (err) {
      setRefreshMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setRefreshing(false);
    }
  }

  function toggleTarget(code: string) {
    setPrefs((p) => ({
      ...p,
      targets: p.targets.includes(code) ? p.targets.filter((c) => c !== code) : [...p.targets, code],
    }));
  }

  function pickQuick(code: string) {
    setFrom(code);
    setDetectHint(null);
  }

  if (!apiOnline) {
    return <p className="form-msg form-msg-error">服务端离线，汇率由服务端提供；请先启动看板服务。</p>;
  }
  if (loadError) {
    return (
      <p className="form-msg form-msg-error" role="alert">
        读不到汇率：{loadError}
      </p>
    );
  }
  if (!view || !snapshot) return <p className="field-hint">加载汇率…</p>;

  const fromInfo = currencyInfo(prefs.from);
  const finalText = result?.ok ? formatIn(prefs.from, result.final) : "";
  const rateBadge = fromRate.demo || view.source === "builtin" ? "示例汇率" : SOURCE_LABEL[view.source];
  const rateShown = formatRate(fromRate.rate === "—" ? "0" : fromRate.rate);
  const usdCny = unitToCny(snapshot, "USD");
  const amountEdited = Boolean(linked) && expr.trim() !== trimAmount(linked?.order.amount);
  const currencyEdited = Boolean(linked) && prefs.from !== linked?.currency;
  const lockValue = fromRate.rate === "—" ? "" : roundTo(fromRate.rate, 6);
  const lockBlock = !linked
    ? ""
    : currencyEdited
      ? `币种改成了 ${prefs.from}，和订单（${linked.currency}）不一致，不能写入。`
      : fromRate.demo || view.source === "builtin"
        ? "现在是示例汇率，不能写入账单；联网刷新汇率后再写。"
        : !lockValue
          ? "没有这种币的汇率。"
          : "";
  const alreadyLocked = Boolean(linked?.order.fxRate) && Number(linked?.order.fxRate) === Number(lockValue);
  const canLock = !lockBlock && !alreadyLocked;

  return (
    <section className="section fx-page fx-stitch" aria-labelledby="fx-heading">
      <h2 id="fx-heading" className="visually-hidden">
        汇率换算
      </h2>

      <div className="fx-status" data-stale={view.stale || view.source === "builtin" ? "1" : undefined}>
        <span>
          {SOURCE_LABEL[view.source]} · {view.day}
          {view.stale ? " · 已超过 36 小时，建议刷新" : ""}
          {fromRate.demo ? " · 缺报价时用示例汇率" : ""}
        </span>
        <button type="button" className="btn-ghost btn-sm" onClick={() => void refresh()} disabled={refreshing}>
          {refreshing ? "刷新中…" : "刷新汇率"}
        </button>
        {refreshMsg ? (
          <span className={refreshMsg.ok ? "form-msg form-msg-ok" : "form-msg form-msg-error"} role="status">
            {refreshMsg.text}
          </span>
        ) : null}
      </div>

      <article className="fx-quick-card" aria-labelledby="fx-quick-title">
        <header className="fx-quick-head">
          <div>
            <h3 id="fx-quick-title">物流费用快速换算</h3>
            <p className="fx-quick-note">
              {fromRate.demo || view.source === "builtin"
                ? `当前采用示例汇率（1 USD ≈ ${formatRate(usdCny.rate)} CNY），仅作台账参考，非实时牌价。`
                : `按 ${SOURCE_LABEL[view.source]} 折算（1 USD ≈ ${formatRate(usdCny.rate)} CNY）。`}
            </p>
          </div>
          <span className="fx-rate-badge" data-demo={fromRate.demo || view.source === "builtin" ? "1" : undefined}>
            {rateBadge}
          </span>
        </header>

        {lockMsg?.ok ? (
          <div className="fx-lock-banner" role="status">
            <span>✓ {lockMsg.text}</span>
            <button type="button" className="fx-bill-link" onClick={onOpenBill}>
              在账单中查看
            </button>
          </div>
        ) : null}

        {apiOnline ? <FxOrderPicker index={pickIndex} linked={linked} onPick={pickOrder} /> : null}

        <div className="fx-quick-cells" role="group" aria-label="快速换算">
          <label className="fx-cell">
            <span className="fx-cell-label">
              原币金额
              {linked ? (
                <span className="fx-src-tag" data-edited={amountEdited ? "1" : undefined}>
                  {amountEdited ? "已手动修改" : "来自订单"}
                </span>
              ) : null}
            </span>
            <span className="fx-cell-body fx-cell-amount">
              <select
                value={prefs.from}
                aria-label="原币种"
                onChange={(e) => pickQuick(e.target.value)}
              >
                {CURRENCIES.filter((c) => view.rates[c.code] || DEMO_CNY_RATES[c.code as (typeof QUICK_CODES)[number]]).map(
                  (c) => (
                    <option key={c.code} value={c.code}>
                      {c.code}
                    </option>
                  ),
                )}
              </select>
              <input
                inputMode="decimal"
                autoComplete="off"
                value={expr}
                placeholder="0.00"
                onChange={(e) => typeExpr(e.target.value)}
                onPaste={(e) => {
                  const el = e.currentTarget;
                  e.preventDefault();
                  pasteAmount(e.clipboardData.getData("text"), [el.selectionStart ?? expr.length, el.selectionEnd ?? expr.length]);
                }}
                aria-label="原币金额"
              />
            </span>
          </label>

          <div className="fx-cell fx-cell-dir" aria-hidden="true">
            <span className="fx-cell-label">
              币种方向
              {linked ? (
                <span className="fx-src-tag" data-edited={currencyEdited ? "1" : undefined}>
                  {currencyEdited ? "已手动修改" : "来自订单"}
                </span>
              ) : null}
            </span>
            <span className="fx-dir-pill">
              {prefs.from} → CNY
            </span>
          </div>

          <div className="fx-cell">
            <span className="fx-cell-label">采用汇率{fromRate.demo ? "（示例）" : ""}</span>
            <span className="fx-cell-body fx-cell-rate tabular-nums">× {rateShown}</span>
          </div>

          <div className="fx-cell fx-cell-out">
            <span className="fx-cell-label">折合金额</span>
            <span className="fx-cell-body fx-cell-cny tabular-nums">
              {quickCny ? `CNY ${formatMoney(roundTo(quickCny, 2), 2, { minimumFractionDigits: 2 })}` : "CNY —"}
            </span>
          </div>
        </div>

        <div className="fx-result-bar">
          <p>
            换算结果:{" "}
            {quickCny ? (
              <>
                {prefs.from} {expr.trim() || "0"} × {rateShown} = CNY{" "}
                {formatMoney(roundTo(quickCny, 2), 2, { minimumFractionDigits: 2 })}
                {fromRate.demo || view.source === "builtin" ? "（示例汇率）" : ""}
              </>
            ) : (
              "输入金额后显示折合人民币"
            )}
          </p>
          <div className="fx-result-actions">
            {quickCny ? (
              <CopyButton
                text={`${prefs.from} ${expr.trim() || "0"} × ${rateShown} = CNY ${formatMoney(roundTo(quickCny, 2), 2, { minimumFractionDigits: 2 })}`}
                label="复制结果"
              />
            ) : null}
            {linked ? (
              <>
                {linked.order.fxRate ? (
                  <button type="button" className="btn-ghost btn-sm" disabled={locking} onClick={() => void lockRate(null)}>
                    清除锁定
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={locking || !canLock}
                  title={lockBlock || `把 1 ${linked.currency} = ${lockValue} CNY 锁到这单，账单按它折算`}
                  onClick={() => void lockRate(lockValue)}
                >
                  {locking ? "写入中…" : alreadyLocked ? "已写入" : linked.order.fxRate ? "改用当前汇率" : "写入该订单账单"}
                </button>
              </>
            ) : (
              <button type="button" className="fx-bill-link" onClick={onOpenBill}>
                在账单中查看这笔费用 ›
              </button>
            )}
          </div>
        </div>
        {linked ? (
          <p className="fx-lock-note">
            {lockBlock
              ? lockBlock
              : `写入的是汇率：账单按这单原金额 ${linked.currency} ${trimAmount(linked.order.amount)} × ${lockValue} 折算，之后汇率怎么变这单都不变；点「清除锁定」恢复按${linked.order.orderedAt ? "下单" : "录入"}那天的汇率自动折算。`}
            {linked.order.amountCny && linked.order.amountCny.rateSource !== "manual"
              ? ` 现在账单按${linked.order.orderedAt ? "下单" : "录入"}那天的汇率折合 CNY ${formatMoney(roundTo(linked.order.amountCny.cny, 2), 2, { minimumFractionDigits: 2 })}。`
              : ""}
          </p>
        ) : null}
        {lockMsg && !lockMsg.ok ? (
          <p className="form-msg form-msg-error" role="alert">
            {lockMsg.text}
          </p>
        ) : null}
      </article>

      <section className="fx-pairs-card" aria-labelledby="fx-pairs-title">
        <header className="fx-pairs-head">
          <h3 id="fx-pairs-title">
            {view.source === "builtin" ? "常用海淘币种示例汇率" : "常用海淘币种汇率"}
          </h3>
          <span className="field-hint">
            {view.source === "builtin" ? "示例汇率 · 仅作台账折算参考" : "仅作台账折算参考"}
          </span>
        </header>
        <div className="fx-pairs-grid" role="list">
          {quickPairs.map((p) => (
            <button
              key={p.code}
              type="button"
              role="listitem"
              className="fx-pair"
              data-active={prefs.from === p.code ? "1" : undefined}
              onClick={() => pickQuick(p.code)}
            >
              <span className="fx-pair-code">
                {p.code} → CNY
              </span>
              <strong className="fx-pair-rate tabular-nums">{formatRate(p.rate)}</strong>
              <span className="fx-pair-meta">
                {p.info.name}
                {p.demo || view.source === "builtin" ? " · 示例汇率" : ` · ${SOURCE_LABEL[view.source]}`}
              </span>
            </button>
          ))}
        </div>
      </section>

      <div className="settings-card fx-card">
        <div className="fx-calc-layout">
          <FxCalculator
            inputRef={inputRef}
            expr={expr}
            tape={done.trim() || (result?.ok && /[^\d.,−-]|\d[−-]/.test(expr) ? `= ${formatPlain(prefs.from, result.entered)}` : "")}
            out={out == null ? "" : formatPlain(prefs.to, out)}
            from={prefs.from}
            to={prefs.to}
            usable={usable}
            hint={detectHint}
            lit={lit}
            onType={typeExpr}
            onPaste={pasteAmount}
            onPress={press}
            onEnter={typedKey}
            onPickFrom={pickQuick}
            onPickTo={setTo}
            onSwap={swap}
            onOther={(code) => adoptCurrency(code)}
            onHistory={() => goToCard("fx-history-heading")}
            onReadClipboard={typeof navigator.clipboard?.readText === "function" ? () => void readClipboard() : undefined}
          />

          <div className="fx-side">
            <div className="fx-chips" aria-label="折扣与税">
              {ADJUSTMENT_CHIPS.map((c) => (
                <button key={c.label} type="button" className="chip" onClick={() => setAdjustments((a) => [...a, c.adj])}>
                  {c.label}
                </button>
              ))}
              {adjustments.length ? (
                <button type="button" className="chip" onClick={() => setAdjustments((a) => a.slice(0, -1))}>
                  ↩ 撤销
                </button>
              ) : null}
            </div>

            <p id="fx-expr-msg" className="field-hint" aria-live="polite">
              {result && !result.ok
                ? result.reason === "empty"
                  ? "点按键或直接敲电脑键盘输入金额（回车 = 等于，Esc = 清空，也能粘贴「￥1,980」「19,99 €」「$19.99」这样的价格，自动认出是哪国的钱），各币种价格马上显示出来。"
                  : result.reason === "no_rate"
                    ? "这种币没有汇率。"
                    : "算式看不懂，检查一下符号和括号。"
                : result?.ok
                  ? `${formatIn(prefs.from, result.entered)}${result.steps.length ? ` → ${result.steps.join(" → ")} → ${finalText}` : ""}`
                  : ""}
            </p>

            {result?.ok ? (
              <ul className="fx-results">
                {result.rows.map((r) => {
                  const info = currencyInfo(r.code);
                  return (
                    <li key={r.code}>
                      <span className="fx-cur">
                        {info.flag} {r.code} <small>{info.name}</small>
                      </span>
                      <span className="fx-val">
                        {formatIn(r.code, r.value)}
                      </span>
                    </li>
                  );
                })}
                {result.cnyWithFee ? (
                  <li className="fx-fee">
                    <span className="fx-cur">刷卡实付（含 {prefs.feePercent}% 手续费）</span>
                    <span className="fx-val">{formatIn("CNY", result.cnyWithFee)}</span>
                  </li>
                ) : null}
              </ul>
            ) : null}
        {refund && result?.ok ? (
          <p className="field-hint">
            {rule!.name}离境退税（{Number(rule!.refundRate) * 100}%）：退税后约 {formatIn(prefs.from, refund.net)}，可退{" "}
            {formatIn(prefs.from, refund.refunded)}。{rule!.note}
          </p>
        ) : null}

        {result?.ok && !minus ? (
          <div className="provider-actions">
            <button type="button" className="btn-primary btn-sm" onClick={() => setAdding((v) => !v)}>
              {adding ? "收起" : "记成订单"}
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={onOpenBill}>
              看账单
            </button>
          </div>
        ) : null}

          </div>
        </div>

        {adding && result?.ok && !minus ? (
          <RecordOrderForm
            amount={roundTo(result.final, fromInfo.decimals)}
            currency={prefs.from}
            onCreate={onCreateOrder}
            onDone={() => setAdding(false)}
          />
        ) : null}
      </div>

      <FxHistoryCard
        history={history}
        onRestore={restore}
        onRemove={(id) => setHistory((h) => removeHistory(h, id))}
        onClear={() => setHistory([])}
      />

      <details className="settings-card fx-settings">
        <summary>显示哪些币种、刷卡手续费、退税地区</summary>
        <div className="fx-target-list">
          {CURRENCIES.filter((c) => view.rates[c.code]).map((c) => (
            <label key={c.code} className="fx-target">
              <input type="checkbox" checked={prefs.targets.includes(c.code)} onChange={() => toggleTarget(c.code)} />
              {c.flag} {c.code} {c.name}
            </label>
          ))}
        </div>
        <label className="field fx-fee-field">
          <span>信用卡外币手续费（%，0–20，留空表示不算）</span>
          <input
            inputMode="decimal"
            value={prefs.feePercent}
            placeholder="例如 1.5"
            onChange={(e) => setPrefs((p) => ({ ...p, feePercent: e.target.value }))}
            aria-invalid={!feeOk}
          />
          {!feeOk ? <small className="form-msg form-msg-error">请填 0 到 20 之间的数字</small> : null}
        </label>
        <label className="field">
          <span>退税地区（原币种是该地区货币时显示退税估算）</span>
          <select value={region} onChange={(e) => setRegion(e.target.value)}>
            {Object.values(REGION_RULES).map((r) => (
              <option key={r.code} value={r.code}>
                {r.name}（{r.currency}）
              </option>
            ))}
          </select>
        </label>
      </details>
    </section>
  );
}

function FxHistoryCard({
  history,
  onRestore,
  onRemove,
  onClear,
}: {
  history: FxHistoryEntry[];
  onRestore: (e: FxHistoryEntry) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}) {
  const [confirming, setConfirming] = useState(false);

  return (
    <section className="settings-card fx-history" aria-labelledby="fx-history-heading">
      <div className="settings-card-head">
        <h3 id="fx-history-heading">
          计算历史{history.length ? <span className="fx-history-count">{history.length}</span> : null}
        </h3>
        {history.length ? (
          confirming ? (
            <span className="fx-history-confirm">
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => {
                  onClear();
                  setConfirming(false);
                }}
              >
                确定清空
              </button>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setConfirming(false)}>
                取消
              </button>
            </span>
          ) : (
            <button type="button" className="btn-ghost btn-sm" onClick={() => setConfirming(true)}>
              清空
            </button>
          )
        ) : null}
      </div>
      {history.length ? (
        <>
          <p className="field-hint">按「=」或回车时自动记下，只存在这台浏览器里，最多 50 条。点一条可以接着算。</p>
          <ol className="fx-history-list">
            {history.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  className="fx-history-item"
                  onClick={() => onRestore(e)}
                  title="放回计算器接着算"
                >
                  <span className="fx-history-time">{historyTime(e.at)}</span>
                  <span className="fx-history-expr">
                    {e.expr}
                    {e.steps.length ? <small> · {e.steps.join(" → ")}</small> : null}
                  </span>
                  <span className="fx-history-val">
                    {formatIn(e.from, e.final)}
                    {e.cny ? <small>≈ {formatIn("CNY", e.cny)}</small> : null}
                  </span>
                </button>
                <button
                  type="button"
                  className="fx-history-del"
                  aria-label={`删除这条：${e.expr}`}
                  title="删除这条"
                  onClick={() => onRemove(e.id)}
                >
                  ×
                </button>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p className="field-hint">还没有记录。算完按「=」或回车，结果会记在这里，点一条就能放回计算器接着算。</p>
      )}
    </section>
  );
}

function RecordOrderForm({
  amount,
  currency,
  onCreate,
  onDone,
}: {
  amount: string;
  currency: string;
  onCreate: (input: ConfirmedOrderInput) => Promise<{ ok: boolean; message: string } | void> | void;
  onDone: () => void;
}) {
  const [platform, setPlatform] = useState("");
  const [itemNote, setItemNote] = useState("");
  const [orderNo, setOrderNo] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!itemNote.trim()) {
      setMsg({ ok: false, text: "写一下买的是什么" });
      return;
    }
    setSaving(true);
    try {
      const r = await onCreate({
        itemNote: itemNote.trim(),
        platform: platform.trim() || undefined,
        orderNo: orderNo.trim() || undefined,
        amount,
        currency,
        orderedAt: new Date().toISOString(),
      });
      const ok = r ? r.ok : true;
      setMsg({ ok, text: r?.message || "已记成订单" });
      if (ok) setTimeout(onDone, 1200);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="fx-record" onSubmit={(e) => void submit(e)}>
      <p className="field-hint">
        金额 {formatIn(currency, amount)}（{currency}），下单日期记为今天；保存后在「清单」和「账单」里能看到。
      </p>
      <label className="field">
        <span>买的什么</span>
        <input value={itemNote} onChange={(e) => setItemNote(e.target.value)} maxLength={200} />
      </label>
      <label className="field">
        <span>平台（可不填）</span>
        <input value={platform} onChange={(e) => setPlatform(e.target.value)} maxLength={80} placeholder="例如 Amazon.co.jp" />
      </label>
      <label className="field">
        <span>订单号（可不填）</span>
        <input value={orderNo} onChange={(e) => setOrderNo(e.target.value)} maxLength={80} />
      </label>
      <div className="provider-actions">
        <button type="submit" className="btn-primary btn-sm" disabled={saving}>
          {saving ? "保存中…" : "保存订单"}
        </button>
        {msg ? (
          <span className={msg.ok ? "form-msg form-msg-ok" : "form-msg form-msg-error"} role="status">
            {msg.text}
          </span>
        ) : null}
      </div>
    </form>
  );
}
