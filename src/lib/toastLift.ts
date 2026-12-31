/** 会贴在屏幕底下的按键条：抽屉和弹窗的底部、转运勾选条和它的「打标签」、包裹编辑的保存条、日期面板、AI 助手的输入框 */
const BARS = ".od-foot, .home-qd-foot, .img-dialog-foot, .confirm-dialog-actions, .fwd-selbar, .fwd-tagmenu-panel, .parcel-save, .mrp-foot, .ai-chat-foot-area";

type Span = { top: number; bottom: number };

/**
 * 提示条离屏幕底多高，才不压住这些按键条；没压着的回 0，照平常放。
 * height 是提示条的高，screen 是屏幕底边的位置，rest 是平常离底边多远。
 */
export function toastLift(bars: Span[], height: number, screen: number, rest = 20, gap = 10): number {
  let lift = 0;
  for (const bar of [...bars].sort((a, b) => b.bottom - a.bottom)) {
    const bottom = screen - Math.max(rest, lift);
    if (bar.top < bottom && bar.bottom > bottom - height) lift = Math.round(screen - bar.top + gap);
  }
  // 屏幕很矮时宁可压着一点，也不顶出屏幕
  return Math.max(0, Math.min(lift, screen - height - gap));
}

/** 眼前真看得到、提示条左右够得着的按键条（电脑上抽屉在右边，提示条在中间，不一定碰得到）。
    被抽屉盖在底下的、滚到屏幕外的不算；toast 是提示条自己，看的时候当它不在。 */
export function barsInView(toast: Element): Span[] {
  const own = toast.getBoundingClientRect();
  return [...document.querySelectorAll(BARS)].flatMap((bar) => {
    const { left, right, top, bottom } = bar.getBoundingClientRect();
    if (right <= own.left || left >= own.right) return [];
    const middle = (Math.max(top, 0) + Math.min(bottom, window.innerHeight)) / 2;
    const front = document.elementsFromPoint((left + right) / 2, middle).find((el) => !toast.contains(el));
    return front && bar.contains(front) ? [{ top, bottom }] : [];
  });
}
