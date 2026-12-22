/**
 * 待办分「工作」「货物」两类（R3.5、R6.1）。kind 空着的按挂的对象判断：
 * 挂了订单、包裹、待核实的是货物，其余是工作。手动选过的以选的为准。
 */
export type TaskKind = "work" | "goods";
export const TASK_KIND_LABEL: Record<TaskKind, string> = { work: "工作", goods: "货物" };
const GOODS_TYPES = new Set(["customs", "payment", "pickup", "review"]);

export function taskKind(t: { kind?: string | null; type?: string | null; objectType?: string | null }): TaskKind {
  if (t.kind === "work" || t.kind === "goods") return t.kind;
  return t.objectType || GOODS_TYPES.has(t.type ?? "") ? "goods" : "work";
}
export const isWorkTask = (t: Parameters<typeof taskKind>[0]) => taskKind(t) === "work";
