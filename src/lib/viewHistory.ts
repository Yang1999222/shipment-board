export type ViewHistory<T> = {
  entries: T[];
  index: number;
};

export function createViewHistory<T>(initial: T): ViewHistory<T> {
  return { entries: [initial], index: 0 };
}

export function currentView<T>(h: ViewHistory<T>): T {
  return h.entries[h.index]!;
}

/** Record a new view; drops any forward entries. No-op when unchanged. */
export function pushView<T>(h: ViewHistory<T>, next: T, limit = 50): ViewHistory<T> {
  if (currentView(h) === next) return h;
  const kept = h.entries.slice(0, h.index + 1);
  kept.push(next);
  const trimmed = kept.length > limit ? kept.slice(kept.length - limit) : kept;
  return { entries: trimmed, index: trimmed.length - 1 };
}

export function canGoBack<T>(h: ViewHistory<T>): boolean {
  return h.index > 0;
}

export function canGoForward<T>(h: ViewHistory<T>): boolean {
  return h.index < h.entries.length - 1;
}

export function goBack<T>(h: ViewHistory<T>): ViewHistory<T> {
  return canGoBack(h) ? { ...h, index: h.index - 1 } : h;
}

export function goForward<T>(h: ViewHistory<T>): ViewHistory<T> {
  return canGoForward(h) ? { ...h, index: h.index + 1 } : h;
}
