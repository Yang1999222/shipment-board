import { markFreshPage } from "./freshPage.ts";

/** v2.22.0: 运单详情「在地图上看」→ 运输地图打开时直接看这一票。 */
let pending: string | null = null;

export function presetMapPackage(packageId: string) {
  pending = packageId;
  markFreshPage("transitMap");
}

export function takeMapPackage(): string | null {
  const id = pending;
  pending = null;
  return id;
}
