/**
 * 分段转 JSON（v2.17.4）：结果和 JSON.stringify(value) 一字不差，但大数组每 sliceRows 行
 * 让出一次事件循环。台账导出 23.5 MB 一次 JSON.stringify 要 0.5 s 多，期间看板不响应。
 *
 * 只拆顶层对象和它下一层（{ ok, backup: { orders: [...], ... } } 这种），更深的整个交给
 * JSON.stringify；规则（toJSON、undefined 省略 / 数组里变 null、函数、symbol）都按它来。
 */
import { setImmediate as yieldNow } from "node:timers/promises";

const SLICE_ROWS = 2000;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  if (typeof (v as { toJSON?: unknown }).toJSON === "function") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

async function arrayJson(arr: unknown[], sliceRows: number): Promise<string> {
  const parts: string[] = [];
  for (let i = 0; i < arr.length; i += sliceRows) {
    if (i > 0) await yieldNow();
    const chunk = JSON.stringify(arr.slice(i, i + sliceRows));
    // "[a,b]" → "a,b"；空块不会出现（i < length）
    parts.push(chunk.slice(1, -1));
  }
  return `[${parts.join(",")}]`;
}

async function valueJson(v: unknown, depth: number, sliceRows: number): Promise<string | undefined> {
  if (Array.isArray(v) && v.length > sliceRows) return arrayJson(v, sliceRows);
  if (depth > 0 && isPlainObject(v)) {
    const parts: string[] = [];
    for (const [k, child] of Object.entries(v)) {
      const s = await valueJson(child, depth - 1, sliceRows);
      if (s !== undefined) parts.push(`${JSON.stringify(k)}:${s}`);
    }
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(v);
}

export async function stringifyInSlices(value: unknown, sliceRows = SLICE_ROWS): Promise<string> {
  return (await valueJson(value, 2, sliceRows)) ?? "undefined";
}
