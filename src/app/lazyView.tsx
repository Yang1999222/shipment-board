import { lazy, useState, type ComponentType } from "react";

/**
 * A page loaded on first use, like React.lazy, plus a `preload()`.
 *
 * React.lazy shows the Suspense fallback for a frame on first render even
 * when the file is already downloaded. Here, once `preload()` (or a first
 * render) has the module, the page renders straight away, without the
 * 「加载中…」 flash.
 */
export function lazyView<P extends object, M>(
  load: () => Promise<M>,
  pick: (m: M) => ComponentType<P>,
): { View: ComponentType<P>; preload: () => Promise<void> } {
  let loaded: ComponentType<P> | null = null;
  const remember = (m: M) => {
    loaded = pick(m);
    return loaded;
  };
  const Lazy = lazy(() => load().then((m) => ({ default: remember(m) })));
  function View(props: P) {
    // Decided once per mount: switching from Lazy to the loaded component
    // later would remount the page and lose its state.
    const [Comp] = useState(() => loaded);
    return Comp ? <Comp {...props} /> : <Lazy {...props} />;
  }
  return {
    View,
    preload: () => load().then((m) => void remember(m)),
  };
}

const pages: { preload: () => Promise<void> }[] = [];
/** 看板的一个页面：声明时自动记进预载的名单（手写名单时漏过「转运仓库」，第一次打开总要多等 0.3 秒）。 */
export const pageView: typeof lazyView = (load, pick) => {
  const view = lazyView(load, pick);
  pages.push(view);
  return view;
};
/** 把看板的页面都读好（读不到的不管：用到时会再读一次）。 */
export const loadPages = () => Promise.all(pages.map((v) => v.preload().catch(() => {})));
