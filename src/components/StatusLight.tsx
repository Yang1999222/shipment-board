import { useEffect, useRef } from "react";
import type { PackageLight } from "../../shared/domain/packageLight.ts";
import { watchLight } from "../lib/lightBeat.ts";

const BREATHES = new Set(["blue", "yellow", "red"]);

/**
 * 包裹状态灯。颜色从 shipmentLight / packageLight 来，页面不自己挑颜色。
 * 灯旁边就有同样的字时不用给 speak；放在商品名前面、旁边没有状态字的给 speak，读屏软件才念得出来。
 */
export function StatusLight({ light, speak, className }: { light: Pick<PackageLight, "color" | "title">; speak?: boolean; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const moving = BREATHES.has(light.color);
  useEffect(() => (moving && ref.current ? watchLight(ref.current) : undefined), [moving, light.color]);
  return (
    <span
      // 换颜色就换一盏新的：光晕从整页的节拍接着走
      key={light.color}
      ref={ref}
      className={className ? `pk-light ${className}` : "pk-light"}
      data-light={light.color}
      title={light.title}
      {...(speak ? { role: "img", "aria-label": light.title } : { "aria-hidden": true })}
    />
  );
}
