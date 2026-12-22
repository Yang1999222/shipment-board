import { useState, type ReactNode } from "react";

const KEY = "wuliu-home-flow-open-v1";
const read = () => {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};

/** 在途流转看板：v3.1 起放在总表下面，默认收起；展开过就记住。收起时不渲染里面的卡片。 */
export function HomeFlowPanel({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(read);
  return (
    <details
      className="trade-more home-flow-panel"
      open={open}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        setOpen(next);
        try {
          window.localStorage.setItem(KEY, next ? "1" : "0");
        } catch {
          /* 记不住就每次默认收起 */
        }
      }}
    >
      <summary>在途流转看板</summary>
      {open ? children : null}
    </details>
  );
}
