import type { ReactNode, RefObject } from "react";
import { CURRENCIES, currencyInfo, placeOf } from "../lib/fxCalc.ts";

type CalcKey = { key: string; label?: ReactNode; kind: "num" | "op" | "fn"; aria?: string };

const Backspace = () => (
  <svg viewBox="0 0 32 24" aria-hidden="true">
    <path d="M11 3h15a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H11L3 12z" />
    <path d="m15 8.5 7 7m0-7-7 7" />
  </svg>
);

/** 键盘：4 列 × 5 行，照手机计算器的排法（v3.12.0）。括号没有键，电脑键盘照样能打。 */
const KEYS: CalcKey[] = [
  { key: "⌫", label: <Backspace />, kind: "fn", aria: "退格" },
  { key: "C", label: "AC", kind: "fn", aria: "清空" },
  { key: "%", kind: "fn", aria: "百分号" },
  { key: "÷", kind: "op", aria: "除" },
  { key: "7", kind: "num" },
  { key: "8", kind: "num" },
  { key: "9", kind: "num" },
  { key: "×", kind: "op", aria: "乘" },
  { key: "4", kind: "num" },
  { key: "5", kind: "num" },
  { key: "6", kind: "num" },
  { key: "−", kind: "op", aria: "减" },
  { key: "1", kind: "num" },
  { key: "2", kind: "num" },
  { key: "3", kind: "num" },
  { key: "+", kind: "op", aria: "加" },
  { key: "±", label: <span className="fx-key-sign">+/−</span>, kind: "num", aria: "正负号" },
  { key: "0", kind: "num" },
  { key: ".", kind: "num", aria: "小数点" },
  { key: "=", kind: "op", aria: "等于" },
];

/** 数字越长字越小，一行放得下 */
function fit(text: string): string {
  const n = text.length;
  return n <= 6 ? "3.25rem" : n <= 8 ? "2.55rem" : n <= 11 ? "1.95rem" : n <= 16 ? "1.35rem" : "1.05rem";
}

/** 数字右边的币种：代码、哪个国家的，点了换一种。 */
function CurrencyPick({ code, label, usable, onPick }: { code: string; label: string; usable: (code: string) => boolean; onPick: (code: string) => void }) {
  return (
    <label className="fx-pad-cur">
      <span className="fx-pad-code">{code}</span>
      <svg viewBox="0 0 12 20" aria-hidden="true">
        <path d="m2 7 4-4 4 4M2 13l4 4 4-4" />
      </svg>
      <small>{placeOf(code)}</small>
      <select aria-label={label} value={code} onChange={(e) => onPick(e.target.value)}>
        {CURRENCIES.filter((c) => usable(c.code)).map((c) => (
          <option key={c.code} value={c.code}>
            {c.code} {c.name}（{placeOf(c.code)}）
          </option>
        ))}
      </select>
    </label>
  );
}

export type FxHint = { text: string; /** 猜的：点一下改成这种 */ other?: string | null };

/** 汇率计算器：上面是输入的钱，下面是换算出来的钱，中间一个箭头上下对调（v3.12.0，照用户给的手机计算器做）。 */
export function FxCalculator({
  inputRef,
  expr,
  tape,
  out,
  from,
  to,
  usable,
  hint,
  lit,
  onType,
  onPaste,
  onPress,
  onEnter,
  onPickFrom,
  onPickTo,
  onSwap,
  onOther,
  onHistory,
  onReadClipboard,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  expr: string;
  /** 数字上面的小字：算式算出来是多少，或者刚才那道算式 */
  tape: string;
  /** 换算出来的数，算不出是空的 */
  out: string;
  from: string;
  to: string;
  usable: (code: string) => boolean;
  hint: FxHint | null;
  lit: string | null;
  onType: (value: string) => void;
  onPaste: (raw: string, at: [number, number]) => void;
  onPress: (key: string) => void;
  /** 在格子里敲键盘；处理了返回 true */
  onEnter: (key: string) => boolean;
  onPickFrom: (code: string) => void;
  onPickTo: (code: string) => void;
  onSwap: () => void;
  onOther: (code: string) => void;
  onHistory: () => void;
  /** 没有它就不放「粘贴」按钮（浏览器不让页面读剪贴板） */
  onReadClipboard?: () => void;
}) {
  return (
    <div className="fx-calc">
      <div className="fx-pad-top">
        <button type="button" className="fx-pad-round" aria-label="看计算历史" title="计算历史" onClick={onHistory}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 6.5V12H7.5" />
          </svg>
        </button>
        <p className="fx-pad-hint" role="status">
          {hint?.text}
          {hint?.other ? (
            <button type="button" onClick={() => onOther(hint.other!)}>
              改成{currencyInfo(hint.other).name}
            </button>
          ) : null}
        </p>
        {onReadClipboard ? (
          <button type="button" className="fx-pad-round" aria-label="粘贴金额，自动认币种" title="粘贴金额，自动认币种" onClick={onReadClipboard}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9 4.5H6.5A1.5 1.5 0 0 0 5 6v13.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H15" />
              <rect x="9" y="3" width="6" height="3.5" rx="1" />
              <path d="M9 11.5h6M9 15.5h4" />
            </svg>
          </button>
        ) : null}
      </div>

      <div className="fx-pad-screen">
        <output className="fx-pad-tape">{tape}</output>
        <div className="fx-pad-row">
          <input
            ref={inputRef}
            style={{ fontSize: fit(expr || "0") }}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={expr}
            placeholder="0"
            aria-label="金额或算式，比如 1980×3+500"
            aria-describedby="fx-expr-msg"
            onChange={(e) => onType(e.target.value)}
            onPaste={(e) => {
              const el = e.currentTarget;
              e.preventDefault();
              onPaste(e.clipboardData.getData("text"), [el.selectionStart ?? expr.length, el.selectionEnd ?? expr.length]);
            }}
            onKeyDown={(e) => {
              if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.nativeEvent.isComposing && onEnter(e.key)) e.preventDefault();
            }}
          />
          <CurrencyPick code={from} label="原币种" usable={usable} onPick={onPickFrom} />
        </div>
        <div className="fx-pad-mid">
          <button type="button" aria-label="上下对调" title="上下对调" onClick={onSwap}>
            <svg viewBox="0 0 28 24" aria-hidden="true">
              <path d="M8 21V4M3 9l5-5 5 5M20 3v17M15 15l5 5 5-5" />
            </svg>
          </button>
        </div>
        <div className="fx-pad-row" data-out="1">
          <output aria-label={`换算成${currencyInfo(to).name}`} style={{ fontSize: fit(out || "0") }}>
            {out || "0"}
          </output>
          <CurrencyPick code={to} label="换算成哪种货币" usable={usable} onPick={onPickTo} />
        </div>
      </div>

      <div className="fx-keypad" role="group" aria-label="计算键盘">
        {KEYS.map((k) => (
          <button key={k.key} type="button" className="fx-key" data-kind={k.kind} data-lit={lit === k.key ? "1" : undefined} aria-label={k.aria} onClick={() => onPress(k.key)}>
            {k.label ?? k.key}
          </button>
        ))}
      </div>
    </div>
  );
}
