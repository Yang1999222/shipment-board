/** v2.24.0 手机 / 窄屏：几张宽表在手机上改成卡片，窄屏规则不能被后面的默认规则盖掉。 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { trackPageTop } from "../src/lib/pageTop.ts";

const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (f: string) => readFileSync(new URL(`../src/pages/${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** 最后一条写到 selector 的 grid-template-columns 所在的 @media（没有就是 null）。 */
function lastColumnsRule(selector: string): { media: string | null; value: string } {
  let media: string | null = null;
  let depth = 0;
  let found: { media: string | null; value: string } | null = null;
  const re = /(@media[^{]+)\{|([^{}]+)\{([^{}]*)\}|\}/g;
  for (const m of css.matchAll(re)) {
    if (m[1]) {
      media = m[1].trim();
      depth = 1;
    } else if (m[2] !== undefined) {
      const sels = m[2].split(",").map((s) => s.trim());
      const col = /grid-template-columns:\s*([^;]+);/.exec(m[3]!);
      if (col && sels.includes(selector)) found = { media: depth ? media : null, value: col[1]!.trim() };
    } else if (depth) {
      depth = 0;
      media = null;
    }
  }
  if (!found) throw new Error(`no rule for ${selector}`);
  return found;
}

/** 某个 @media 里给 selector 写的样式（没写就是空的）。 */
function inMedia(media: string, selector: string): string {
  let now: string | null = null;
  let out = "";
  for (const m of css.matchAll(/(@media[^{]+)\{|([^{}]+)\{([^{}]*)\}|\}/g)) {
    if (m[1]) now = m[1].trim();
    else if (m[2] === undefined) now = null;
    else if (now === `@media ${media}` && m[2].replace(/\/\*[\s\S]*?\*\//g, "").split(",").some((s) => s.trim() === selector)) out += m[3]!.trim();
  }
  return out;
}

describe("手机 / 窄屏排版", () => {
  it("providers page is one column on narrow screens", () => {
    expect(lastColumnsRule(".providers-stitch-split")).toEqual({ media: "@media (max-width: 1000px)", value: "1fr" });
  });

  it("wide tables turn into labelled cards on phones", () => {
    for (const t of [".fwd-table", ".bill-fee-table"]) {
      expect(css).toMatch(new RegExp(`@media \\(max-width: 640px\\)[\\s\\S]*\\${t} thead \\{\\s*display: none;`));
      expect(css).toContain(`${t} td::before {\n    content: attr(data-label);`);
    }
    expect(src("ForwardingPage.tsx").match(/data-label="/g)?.length).toBe(5);
    expect(src("WarehousesPage.tsx").match(/data-label="/g)?.length).toBe(7);
    expect(src("BillPage.tsx").match(/data-label="/g)?.length).toBe(5);
  });

  it("比手机宽一点的窗口：顶栏的搜索框让位，页面名和按钮不变窄，写不下的字收起来", () => {
    expect(inMedia("(min-width: 641px)", ".stitch-topbar .board-topbar-left")).toBe("flex: none;");
    expect(inMedia("(min-width: 641px)", ".stitch-topbar .board-topbar-right > :not(.gs)")).toBe("flex: none;");
    expect(inMedia("(min-width: 641px)", ".stitch-topbar .gs")).toBe("flex: 0 1 380px;");
    for (const s of [".world-clock-week", ".world-clock-chevron", ".ai-chat-open kbd"]) expect(inMedia("(min-width: 641px) and (max-width: 1000px)", `.stitch-topbar ${s}`), s).toBe("display: none;");
    for (const s of [".world-clock-city", ".ai-chat-open-text"]) expect(inMedia("(min-width: 641px) and (max-width: 760px)", `.stitch-topbar ${s}`), s).toBe("display: none;");
    // 只剩图标的按钮，念出来还是全名
    expect(src("../App.tsx")).toContain('className="board-topbar-theme-chip ai-chat-open" title="AI 助手（Ctrl+J）" aria-label="AI 助手（Ctrl+J）"');
  });

  it("侧栏开着、窗口不宽时，搜索结果往右挪，不藏到侧栏底下", () => {
    expect(inMedia("(min-width: 901px)", ".stitch-topbar .gs-panel")).toBe("right: clamp(-319px, 100vw - 1270px, 0px);");
  });

  it("enlarges touch targets only for coarse pointers", () => {
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*\.tm-link,/);
  });

  it("手机宽度上按钮、勾选框至少 40px 高", () => {
    const phone = css.slice(css.indexOf("/* ---- v3.11.0 走查"));
    const tall = /@media \(max-width: 640px\) \{\s*([^{}]+)\{\s*min-height: 40px;/.exec(phone)?.[1] ?? "";
    for (const s of [".detail-sibling-chip", ".track-watch-filter", ".fwd-tab", ".recent-event-cta", ".ledger-stitch .ledger-table .btn-complete"]) expect(tall).toContain(s);
    expect(phone).toMatch(/\.pick-hit \{\s*width: 40px;\s*height: 40px;/);
    // 勾选框包在能点的一圈里
    expect(src("ForwardingPage.tsx").match(/className="pick-hit"/g)?.length).toBe(2);
  });

  it("浅字在每种配色的底色上都看得清（4.5 以上）", () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    const themes = [...css.matchAll(/\{([^{}]*--faint:[^{}]*)\}/g)].map((m) => Object.fromEntries([...m[1]!.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/g)].map((v) => [v[1]!, v[2]!])));
    expect(themes.length).toBeGreaterThanOrEqual(4);
    for (const t of themes) for (const bg of ["bg", "surface-2"]) expect(ratio(t.faint!, t[bg]!), `${t.faint} 在 ${t[bg]} 上`).toBeGreaterThanOrEqual(4.5);
  });
});

describe("手机上点得到、看得全", () => {
  /** 不在任何 @media 里的那条 */
  const base = (selector: string) => {
    let depth = 0;
    let out = "";
    for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(@[^{;]+)\{|([^{}]+)\{([^{}]*)\}|\}/g)) {
      if (m[1]) depth = 1;
      else if (m[2] === undefined) depth = 0;
      else if (!depth && m[2].split(",").some((s) => s.trim() === selector)) out += m[3]!.trim();
    }
    return out;
  };
  const px = (body: string, prop: string) => Number(new RegExp(`(?:^|[;\\s])${prop}:\\s*(-?[\\d.]+)(?:px)?;`).exec(body)?.[1] ?? NaN);

  it("提示条让开底下的按键条，手机、电脑都是", () => {
    expect(base(".toast-region")).toContain("bottom: max(20px, env(safe-area-inset-bottom), var(--toast-lift, 0px));");
    expect(inMedia("(max-width: 900px)", ".toast-region")).toBe("");
  });

  it("「撤销」和 × 在手机上有 40px", () => {
    expect(inMedia("(max-width: 640px)", ".toast-action")).toContain("min-height: 40px;");
    expect(inMedia("(max-width: 640px)", ".toast-close")).toMatch(/width: 40px;\s*height: 40px;/);
  });

  it("点输入框不放大整页：手机上字都是 16px，本来更大的不动", () => {
    const touch = "(max-width: 720px), (pointer: coarse)";
    const small = 'input:not([type="checkbox"]):not([type="radio"]):not([type="range"])';
    // 汇率页的两种大数字：一个写在样式里，一个按位数现算（最小 1.05rem）
    for (const s of [`${small}:not(.fx-cell-amount input):not(.fx-calc input)`, "select", "textarea"]) expect(inMedia(touch, s), s).toBe("font-size: 16px !important;");
    expect(base(".fx-cell-amount input")).toContain("font-size: 1.125rem;");
    const fit = /return n <= 6 \?[^;]+;/.exec(src("../components/FxCalculator.tsx"))?.[0] ?? "";
    const sizes = [...fit.matchAll(/"([\d.]+)rem"/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(3);
    expect(Math.min(...sizes)).toBeGreaterThan(1);
  });

  it("「⋯」菜单按屏幕放，按键在左边时不伸到屏幕外", () => {
    const menu = src("../components/MoreMenu.tsx");
    expect(menu).toContain("popLeft(");
    expect(menu).toContain('style={left == null ? undefined : { left, right: "auto" }}');
  });

  it("往下滚时，勾选条停在页头下面，不盖住页头；页头里打开的面板在它上面", () => {
    const top = px(base(".app-main-top.stitch-main-top"), "z-index");
    expect(top).toBe(5);
    for (const s of [".trade-bulk", ".mail-tools[data-on]"]) {
      // 页头平常 57px，多出一条提示（「看板升级了」）就更高：照量出来的停
      expect(base(s), s).toContain("top: calc(var(--page-top, 57px) + 8px);");
      expect(px(base(s), "z-index"), s).toBeLessThan(top);
      expect(px(inMedia("(max-width: 560px)", s), "top"), s).toBe(101);
    }
  });

  it("页头会变高（帮手的标签换行、多出一条提示）：勾选条照量出来的高度停在它下面", () => {
    let grow = () => {};
    let stopped = false;
    vi.stubGlobal("ResizeObserver", class {
      constructor(fn: () => void) { grow = fn; }
      observe() {}
      disconnect() { stopped = true; }
    });
    const vars: Record<string, string> = {};
    const shell = { style: { setProperty: (k: string, v: string) => { vars[k] = v; } } } as unknown as HTMLElement;
    const head = { offsetHeight: 107 };
    const stop = trackPageTop(shell, head as HTMLElement);
    expect(vars["--page-top"]).toBe("107px");
    head.offsetHeight = 155;
    grow();
    expect(vars["--page-top"]).toBe("155px");
    stop();
    expect(stopped).toBe(true);
    vi.unstubAllGlobals();
    expect(base(".helper-shell .trade-bulk")).toBe("top: calc(var(--page-top, 107px) + 8px);");
    expect(src("../helper/HelperShell.tsx")).toContain('usePageTop(".helper-top")');
    expect(src("../App.tsx")).toContain('usePageTop(".app-main-top")');
  });

  it("世界时间打开后，页头那排按键还点得到", () => {
    expect(px(inMedia("(max-width: 640px)", ".world-clock-panel"), "top")).toBe(64);
    const phone = inMedia("(max-width: 560px)", ".world-clock-panel");
    expect(px(phone, "top")).toBe(101);
    expect(phone).toContain("max-height: min(640px, calc(100dvh - 113px));");
  });

  it("屏幕矮的手机上，选日期的面板不伸到页头底下（最上面一排是「今天」「最近 3 天」）", () => {
    // 底下留 12px，上面让开页头和 8px 空
    expect(inMedia("(max-width: 720px)", ".mrp-direct .mrp-pop")).toContain("max-height: calc(100dvh - 77px);");
    expect(inMedia("(max-width: 560px)", ".mrp-direct .mrp-pop")).toBe("max-height: calc(100dvh - 113px);");
  });

  it("转运勾选条的按键放不下就换行，字不竖着排", () => {
    expect(inMedia("(max-width: 640px)", ".fwd-selbar-actions")).toContain("flex-wrap: wrap;");
    expect(inMedia("(max-width: 640px)", ".fwd-selbar-actions button")).toContain("white-space: nowrap;");
  });

  it("转运勾选条贴在屏幕底下，「打标签」往上开；手机上和条一样宽", () => {
    const panel = '.fwd-selbar[data-floating="true"] .fwd-tagmenu-panel';
    expect(base(panel)).toMatch(/top: auto;\s*bottom: calc\(100% \+ 6px\);/);
    expect(inMedia("(max-width: 640px)", '.fwd-selbar[data-floating="true"] .fwd-tagmenu')).toBe("position: static;");
    expect(inMedia("(max-width: 640px)", panel)).toMatch(/left: 0;\s*width: auto;\s*max-width: none;/);
  });

  it("「复制」「执行」这类短字的按键，不被旁边的长文字挤成竖着的两行", () => {
    for (const s of [".track-watch-copy", ".tm-words-row .tm-link", ".tools-ops-quick li > button", ".aia-head-actions .btn-ghost", ".wh-segs .wh-seg button"]) {
      expect(base(s), s).toMatch(/flex: none;\s*white-space: nowrap;/);
    }
    // 单号长，一行放不下「复制」：单号不折断，「复制」换到下一行
    expect(base(".track-watch-track-row")).toContain("flex-wrap: wrap;");
    // 两组筛选一行放不下就分两行，不把字挤断
    expect(base(".wh-segs")).toContain("flex-wrap: wrap;");
    expect(inMedia("(max-width: 380px)", ".wh-seg-gap")).toBe("display: none;");
  });

  it("手机上「手动导入」标题、表格导入的「取消」不挤成竖着的字，两个按键一样高", () => {
    const phone = "(max-width: 640px)";
    // 说明写不下就到标题下面
    expect(inMedia(phone, ".import-section > .section-label")).toContain("flex-wrap: wrap;");
    // 说明自己一行，按键一行
    expect(inMedia(phone, ".ti-foot")).toBe("flex-wrap: wrap;");
    expect(inMedia(phone, ".ti-foot > .ti-foot-note")).toBe("flex: 1 0 100%;");
    expect(inMedia(phone, ".ti-foot > button")).toMatch(/flex: none;\s*min-height: 42px;\s*white-space: nowrap;/);
  });

  it("账单的全年汇总：几张卡片之间有间隔，手机、电脑都是；手机上日期不断成两行", () => {
    const phone = "(max-width: 640px)";
    for (const s of [".bill-orders th:first-child", ".bill-orders td:first-child"]) expect(inMedia(phone, s), s).toBe("white-space: nowrap;");
    // 日期占的地方从商品那列让出来，表不伸出卡片
    expect(inMedia(phone, ".bill-orders td:nth-child(2)")).toBe("overflow-wrap: anywhere;");
    for (const s of [".bill-year-panel > .settings-card", ".bill-year-panel > .bill-split"]) expect(base(s), s).toBe("margin-top: 16px;");
  });

  it("帮手页头的「配色」菜单：点别处就关，那一下不点到底下的货", () => {
    // 菜单开着时，菜单以外铺一层看不见的，点它就关；底下的收不到这一下
    expect(src("../components/ThemePicker.tsx")).toMatch(/\{menuOpen \? \(\s*<>\s*<div className="theme-menu-away" aria-hidden="true" onClick=\{\(\) => setMenuOpen\(false\)\} \/>/);
    const away = base(".theme-menu-away");
    expect(away).toMatch(/position: fixed;\s*inset: 0;/);
    // 盖住页面和页头别的按键，不盖住菜单自己
    expect(px(away, "z-index")).toBeLessThan(px(base(".theme-menu-panel"), "z-index"));
    expect(px(base(".helper-top"), "z-index")).toBeGreaterThan(px(base(".trade-bulk"), "z-index"));
  });

  it("手机上的小按键：样子不变，外面一圈也能点，凑够 40px，挨着的不互相盖住", () => {
    const phone = "(max-width: 640px)";
    const small = [".nt-tab", ".nt-tool", ".nt-new-btn", ".nt-open", ".nt-group-toggle", ".nt-menu summary", ".pager-num", ".pager-actions > .btn-ghost", ".fwd-pager button", ".carrier-chip"];
    for (const s of small) {
      expect(inMedia(phone, s), s).toContain("position: relative;");
      const ring = inMedia(phone, `${s}::after`);
      expect(ring, s).toMatch(/content: "";\s*position: absolute;\s*top: 50%;\s*left: 50%;\s*width: max\(100%, 40px\);\s*height: max\(100%, 40px\);/);
    }
    // 「⋯」左边紧挨着「查看检测」，只往右加
    expect(inMedia(phone, ".nt-menu summary::after")).toMatch(/left: 0;\s*transform: translateY\(-50%\);/);
    // 换行时上下两排隔够：按键高 + 间隔 ≥ 40
    const gap = (s: string, prop = "gap") => px(inMedia(phone, s), prop);
    expect(28 + gap(".nt-tabs", "row-gap")).toBeGreaterThanOrEqual(40);
    expect(26 + gap(".carrier-chips", "row-gap")).toBeGreaterThanOrEqual(40);
    for (const s of [".pager-actions", ".fwd-pager"]) expect(inMedia(phone, s), s).toBe("flex-wrap: wrap;\n    gap: 12px 10px;");
  });

  it("手机上「看原信」、「去补价格」这类文字按键、资金图例：样子不变，能点的范围到 40px", () => {
    const phone = "(max-width: 640px)";
    const links = [
      ".mail-link", ".trade-capital ul button", ".od-link.trade-left", ".trade-fix-open", ".refund-mail-name", ".aib-unsold .od-link", ".ap-foot-link", ".ap-manage",
      ...[".od-section-head", ".od-box-head", ".trade-panel-head", ".home-todo-more", ".trade-preset", ".tidy-away", ".trade-bulk", ".trade-filters", ".trade-picked > li", ".refund-hint-actions", ".dup-head", ".market-price", ".ap-picked"].map((s) => `${s} > .od-link`),
    ];
    for (const s of links) {
      expect(inMedia(phone, s), s).toContain("position: relative;");
      // 字写成两行的比 40 高，那一圈跟着它
      expect(inMedia(phone, `${s}::after`), s).toMatch(/content: "";\s*position: absolute;\s*top: 50%;\s*left: 50%;\s*width: max\(100%, 40px\);\s*height: max\(100%, 40px\);/);
    }
    // 写在一句话里的不加：上下两行字隔不到 40px，会互相盖住
    for (const s of [".od-link", ".field-hint > .od-link", ".review-known .od-link"]) expect(inMedia(phone, `${s}::after`), s).toBe("");
    // 换行、上下挨着时隔够：按键高 + 间隔 ≥ 40
    const gap = (s: string) => px(inMedia(phone, s), "row-gap");
    expect(24 + gap(".trade-capital ul")).toBeGreaterThanOrEqual(40);
    // 主界面：图例下面隔 10px 就是「去补价格」，图例要 8px、它要 10px
    expect(px(base(".trade-panel"), "gap") + px(inMedia(phone, ".home-number > .trade-left"), "margin-top")).toBeGreaterThanOrEqual(18);
    for (const s of [".mail-links", ".order-mails", ".review-auto ul", ".review-dead ul"]) expect(28 + gap(s), s).toBeGreaterThanOrEqual(40);
    // 「收到的邮件」里那一排本来就有 40px，不再隔开
    expect(gap(".mail-item-acts .mail-links")).toBe(2);
    // 退款那张小卡片：「看原信」下面就是「照信记」
    expect(gap(".refund-hint")).toBeGreaterThanOrEqual((40 - 28) / 2);
  });

  it("名字是不带空格的一长串：在自己那一格里折行，不把抽屉、整页撑宽", () => {
    const wraps = [
      ".trade-picker li span:last-child", ".trade-lines > li > span:first-child", ".detail-stock-name", ".detail-stitch-title", ".detail-id", ".bill-fee-title", ".nt-pkg-name", ".ai-chip", ".aib > .trade-panel > .field-hint",
      ".recent-event-copy", ".search-pick-list button", ".cal-panel-title", ".tm-unknown ul", ".tm-feed-body strong",
    ];
    for (const s of wraps) expect(base(s), s).toContain("overflow-wrap: anywhere;");
    expect(css).toMatch(/\n\.trade-picked > li > span:not\(\.trade-thumb, \.trade-inline\) \{[^}]*overflow-wrap: anywhere;/);
  });

  it("手机上平时少见的几处小按键：能点的范围到 40px，挨着的隔够", () => {
    const phone = "(max-width: 640px)";
    const small = [
      ".ti-failed > .od-link", ".ti-foot-note > .od-link", ".review-auto li > .od-link", ".market-links > a", ".market-panel .trade-lines a",
      ".review-dead summary", ".review-auto > summary", ".review-advanced > summary", ".review-detail-more > summary", ".review-compare-value-row > .copy-btn",
      ".ap-copy-last", ".ap-keep",
    ];
    for (const s of small) {
      expect(inMedia(phone, s), s).toContain("position: relative;");
      expect(inMedia(phone, `${s}::after`), s).toMatch(/content: "";\s*position: absolute;\s*top: 50%;\s*left: 50%;\s*width: max\(100%, 40px\);\s*height: max\(100%, 40px\);/);
    }
    // 「去搜同款」一排链接高 20px、两个字宽 26px：换行、并排都隔够
    const links = inMedia(phone, ".market-links");
    expect(20 + px(links, "row-gap")).toBeGreaterThanOrEqual(40);
    expect(26 + px(links, "column-gap")).toBeGreaterThanOrEqual(40);
    // 上面是「＋ 记一条」（外圈 9px），下面是记过的几条（外圈 11px）
    const apart = px(base(".od-section"), "gap");
    expect(apart + px(links, "margin-block")).toBeGreaterThanOrEqual(10 + 11);
    // 「收起这几封」下面就是「看看是哪些」（外圈 9px）
    expect(px(inMedia(phone, ".review-dead"), "row-gap")).toBeGreaterThanOrEqual(9);
    // 常用商品高 32px；「×」只往右、往上下多出一圈，不盖住左边的名字（点名字末尾不会误删）：26 + 右边 3 + 间距
    const chips = inMedia(phone, ".ap-preset-chips");
    expect(32 + px(chips, "row-gap")).toBeGreaterThanOrEqual(40);
    expect(26 + 3 + px(chips, "column-gap")).toBeGreaterThanOrEqual(40);
    expect(inMedia(phone, ".ap-preset-x")).toContain("position: relative;");
    expect(inMedia(phone, ".ap-preset-x::after")).toMatch(/content: "";\s*position: absolute;\s*top: 50%;\s*left: 0;\s*width: 40px;\s*height: 40px;\s*transform: translateY\(-50%\);/);
    // 「退的是哪几件」一行挨一行
    expect(inMedia(phone, ".refund-pick")).toContain("min-height: 40px;");
  });

  it("常用商品名字太长：末尾是省略号，不是硬切掉", () => {
    // 省略号只在按行排的框里才有，inline-flex 里没有
    expect(base(".ap-preset-pick")).toMatch(/display: inline-block;[\s\S]*overflow: hidden;\s*text-overflow: ellipsis;\s*white-space: nowrap;/);
  });

  it("按邮件核对、转运商费用：勾选框外面 40×40 都能点", () => {
    expect(base(".trade-picked > li > .pick-hit")).toMatch(/position: relative;\s*flex: none;\s*width: auto;\s*height: auto;/);
    expect(base(".trade-picked > li > .pick-hit::after")).toMatch(/content: "";\s*position: absolute;\s*top: 50%;\s*left: 50%;\s*width: 40px;\s*height: 40px;\s*transform: translate\(-50%, -50%\);/);
    for (const f of ["../components/stock/MailCheck.tsx", "../components/tidy/ForwarderFeeDrawer.tsx"]) expect(src(f), f).toMatch(/<label className="pick-hit"><input type="checkbox" className="ledger-check"/);
  });

  it("库存、卖出的卡片：勾选框外面 40×40 都能点", () => {
    const ring = base(".trade-cards > li > .pick-hit::after");
    expect(ring).toMatch(/right: -10px;\s*width: 40px;\s*height: 40px;/);
    // 右边正好到商品名那个按键跟前（卡片里隔 10px）
    expect(px(base(".trade-cards > li"), "gap")).toBe(10);
    expect(src("../components/stock/StockTable.tsx")).toMatch(/<li key=\{u\.id\}[^\n]*\n\s*\{selected \? <label className="pick-hit"><input type="checkbox"/);
    expect(src("SalesPage.tsx")).toContain('{canPick(s) ? <label className="pick-hit">{box(s)}</label> : null}');
  });

  it("手机上运单详情底部两张表的输入框，和别处一个样", () => {
    const phone = "(max-width: 640px)";
    const same = (body: string) => ["width", "min-height", "padding", "border", "border-radius", "background", "color", "font"].map((k) => new RegExp(`(?:^|\\s)${k}: [^;]+;`).exec(body)?.[0].trim());
    const box = same(base(".field input"));
    expect(box).not.toContain(undefined);
    for (const s of ["input", "select", "textarea"]) expect(same(inMedia(phone, `.fulfillment-confirm > label > ${s}`)), s).toEqual(box);
    expect(inMedia(phone, ".fulfillment-confirm > .btn-complete")).toBe("min-height: 40px;");
    // 名字在上、框在下，字也和别处一样
    const name = inMedia(phone, ".fulfillment-confirm > label");
    expect(name).toMatch(/display: grid;\s*gap: 6px;/);
    for (const k of ["color", "font-size", "font-weight"]) expect(new RegExp(`${k}: ([^;]+);`).exec(name)?.[1], k).toBe(new RegExp(`${k}: ([^;]+);`).exec(base(".field > span"))?.[1]);
  });

  it("确认框比屏幕高时能滚，底下的按键不掉到屏幕外", () => {
    expect(base(".confirm-dialog")).toMatch(/max-height: calc\(100dvh - 32px\);\s*overflow-y: auto;/);
    expect(base(".img-dialog")).toContain("max-height: calc(100dvh - 32px);");
  });
});
