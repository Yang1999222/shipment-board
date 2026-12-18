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
