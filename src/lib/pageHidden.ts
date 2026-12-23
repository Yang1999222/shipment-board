/**
 * 页面被留在后台时（v3.4.0，见 docs/ARCHITECTURE.md「页面留在后台的规则」）要收起来的东西。
 * 浏览器把 `showModal` 的窗口和全屏放在最上层，`display: none` 藏不掉它们的作用：
 * 窗口看不见了整页还是点不动，全屏的那块没了只剩黑屏。所以离开时要真的关掉。
 */

type ModalLike = Pick<HTMLDialogElement, "open" | "showModal" | "close">;

/** 给 `useLayoutEffect` 用：离开时关掉窗口，回来时原来开着就再打开。 */
export function keepModal(dialog: ModalLike | null, wasOpen: { current: boolean }): () => void {
  if (dialog && wasOpen.current && !dialog.open) dialog.showModal();
  return () => {
    wasOpen.current = Boolean(dialog?.open);
    if (dialog?.open) dialog.close();
  };
}

type FullscreenDoc = {
  fullscreenElement: { matches(selector: string): boolean } | null;
  exitFullscreen?: () => Promise<void>;
};

/** 现在全屏的是不是 selector 这一块。 */
export function isFullscreen(selector: string, doc: FullscreenDoc = document): boolean {
  return Boolean(doc.fullscreenElement?.matches(selector));
}

/** 全屏的是 selector 这一块就退出；别的东西全屏时不动。 */
export function leaveFullscreen(selector: string, doc: FullscreenDoc = document): void {
  if (isFullscreen(selector, doc)) void doc.exitFullscreen?.().catch(() => undefined);
}

/**
 * 几个一起跑的队列。`alive` 变成 false 就不再领新的，正在做的做完为止；
 * 离开又很快回来时会另开一个队列，旧的要靠它停下，不然同一张图下载两遍。
 */
export async function runQueue<T>(items: readonly T[], workers: number, work: (item: T) => Promise<void>, alive: () => boolean): Promise<void> {
  const left = [...items];
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (left.length && alive()) await work(left.shift()!);
    }),
  );
}
