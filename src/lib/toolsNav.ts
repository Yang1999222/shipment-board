import { markFreshPage } from "./freshPage.ts";

/** v3.18.0 打开「录入与运维」时带的目标：填哪张表单，或者已经选好的表格文件。 */
export type ToolsTarget = { form?: "manual" | "import"; file?: File };
/** 那一页右边「运维工具」的标题 */
export const OPS_CARD = "tools-ops-title";
let pending: ToolsTarget = {};

export function presetTools(target: ToolsTarget) {
  pending = target;
  markFreshPage("tools");
}

export function takeTools(): ToolsTarget {
  const t = pending;
  pending = {};
  return t;
}
