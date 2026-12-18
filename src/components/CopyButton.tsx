import { useEffect, useState } from "react";

/** 单号旁边的「复制」（v2.2.0）：点了显示「已复制」1.5 秒。 */
export function CopyButton({ text, label = "复制" }: { text: string; label?: string }) {
  const [done, setDone] = useState<"" | "ok" | "fail">("");
  useEffect(() => {
    if (!done) return;
    const t = window.setTimeout(() => setDone(""), 1500);
    return () => window.clearTimeout(t);
  }, [done]);
  return (
    <button
      type="button"
      className="copy-btn"
      data-done={done || undefined}
      title={`复制 ${text}`}
      aria-label={`复制 ${text}`}
      onClick={(e) => {
        e.stopPropagation();
        const write = navigator.clipboard?.writeText(text);
        if (!write) {
          setDone("fail");
          return;
        }
        write.then(
          () => setDone("ok"),
          () => setDone("fail"),
        );
      }}
    >
      {done === "ok" ? "已复制" : done === "fail" ? "复制失败" : label}
    </button>
  );
}
