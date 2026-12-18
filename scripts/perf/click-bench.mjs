/**
 * Click → result-on-screen latency for the board's common actions.
 *   UI_URL=http://127.0.0.1:43125/ node scripts/perf/click-bench.mjs [cpuThrottle=1] [rounds=3]
 * Writes real rows: run against a seeded scratch data dir (scripts/perf/seed.ts).
 * LATENCY_MS=400 adds that much latency to every request (a slow disk or a
 * remote server), to check that the UI still answers at once.
 *
 *   complete_ms        ledger row 「完成」 → that row shows 「撤销」
 *   undo_ms            「撤销」 → row shows 「完成」 again
 *   row_moved          did the row jump to another position after the click
 *   review_ignore_ms   核实队列 「忽略」 → item gone from the list
 *   task_feedback_ms   今日待办 checkbox → first visible change (tick / row marked done)
 *   task_complete_ms   今日待办 checkbox → task gone from the list
 *   blocked_ms         main-thread long tasks during the 1.5 s after each click
 */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const throttle = Number(process.argv[2] || 1);
const rounds = Number(process.argv[3] || 3);
const URL_ = process.env.UI_URL || "http://127.0.0.1:43125/";
const PORT = 9400 + Math.floor(Math.random() * 400);
const chrome = spawn(process.env.CHROME || "google-chrome", ["--headless=new", "--no-sandbox", `--user-data-dir=${mkdtempSync(join(tmpdir(), "perf-click-"))}`, `--remote-debugging-port=${PORT}`, "--window-size=1440,1000", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.find((t) => t.type === "page")) break; } catch {} await sleep(200); }
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0; const pending = new Map();
ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } });
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await cdp("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300)); return r.result?.result?.value; };
const evQuick = (expr) => Promise.race([cdp("Runtime.evaluate", { expression: expr, returnByValue: true }).then((r) => r.result?.result?.value), sleep(300).then(() => 0)]);

await cdp("Page.enable"); await cdp("Runtime.enable");
await cdp("Emulation.setCPUThrottlingRate", { rate: throttle });
if (process.env.LATENCY_MS) {
  await cdp("Network.enable");
  await cdp("Network.emulateNetworkConditions", { offline: false, latency: Number(process.env.LATENCY_MS), downloadThroughput: -1, uploadThroughput: -1 });
}
await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
window.__lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push([e.startTime, e.duration]); }).observe({ type: "longtask", buffered: true });
// click, then resolve when cond() holds on a painted frame (or 8 s timeout)
window.__clickUntil = (el, cond) => new Promise((res) => {
  const t0 = performance.now(); el.click();
  const tick = () => { if (cond()) return requestAnimationFrame(() => res(performance.now() - t0)); if (performance.now() - t0 > 8000) return res(-1); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
});
window.__blocked = (since) => Math.round(window.__lt.filter(([s]) => s >= since).reduce((a, [, d]) => a + d, 0));
window.__nav = (label) => { const b = [...document.querySelectorAll('.board-nav-item')].find((x) => x.querySelector('.board-nav-label')?.textContent.trim() === label); b && b.click(); return !!b; };
` });
// The page no longer syncs on open (方案 14); run one sync first so seeded
// package states are settled before rows are picked.
await fetch(new URL("/api/sync/daily", URL_), { method: "POST", headers: { "content-type": "application/json", origin: new URL(URL_).origin }, body: "{}" }).catch(() => {});
await cdp("Page.navigate", { url: URL_ });
for (let i = 0; i < 1500; i++) { const n = await evQuick(`document.querySelectorAll('.home-kanban-card').length`).catch(() => 0); if (n) break; await sleep(20); }
await sleep(3000); // let the first load settle

const out = { throttle, complete_ms: [], undo_ms: [], row_moved: [], review_ignore_ms: [], task_feedback_ms: [], task_complete_ms: [], blocked_ms: [] };
await ev(`__nav('清单')`); await sleep(800);
for (let r = 0; r < rounds; r++) {
  // pick a not-done row on the current page
  const pick = await ev(`(() => { const rows = [...document.querySelectorAll('.ledger li')]; const i = rows.findIndex((li) => li.querySelector('.btn-complete')?.textContent.trim() === '完成'); if (i < 0) return null; window.__key = rows[i].querySelector('.mono-track')?.textContent || rows[i].querySelector('.col.name').textContent; return i; })()`);
  if (pick === null) break;
  const rowExpr = `[...document.querySelectorAll('.ledger li')].find((li) => (li.querySelector('.mono-track')?.textContent || li.querySelector('.col.name').textContent) === window.__key)`;
  let since = await ev(`performance.now()`);
  out.complete_ms.push(Math.round(await ev(`__clickUntil(${rowExpr}.querySelector('.btn-complete'), () => ${rowExpr}?.querySelector('.btn-complete')?.textContent.trim() === '撤销')`)));
  await sleep(1500); out.blocked_ms.push(await ev(`__blocked(${since})`));
  const pos = await ev(`(() => { const rows = [...document.querySelectorAll('.ledger li')]; return rows.indexOf(${rowExpr}); })()`);
  out.row_moved.push(pos !== pick);
  if (pos < 0) continue; // row left the page; cannot undo from here
  since = await ev(`performance.now()`);
  out.undo_ms.push(Math.round(await ev(`__clickUntil(${rowExpr}.querySelector('.btn-complete'), () => ${rowExpr}?.querySelector('.btn-complete')?.textContent.trim() === '完成')`)));
  await sleep(1500); out.blocked_ms.push(await ev(`__blocked(${since})`));
}
await ev(`__nav('核实队列')`); await sleep(800);
for (let r = 0; r < rounds; r++) {
  const since = await ev(`performance.now()`);
  // Stitch layout: the list is a rail on the left; 「暂不采用」 (= ignore) sits in the detail pane of the selected item.
  const ms = await ev(`(() => { const cur = document.querySelector('.review-rail-item[aria-current="true"]') || document.querySelector('.review-rail-item'); if (!cur) return -2; const id = cur.id; const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '暂不采用'); if (!b) return -3; return __clickUntil(b, () => !document.getElementById(id)); })()`);
  out.review_ignore_ms.push(Math.round(ms));
  await sleep(1500); out.blocked_ms.push(await ev(`__blocked(${since})`));
}
// 2026-12 起侧栏叫「待办事情清单」，行是 .nt-row（旧名「今日待办」/ .task-card 找不到时会一直记 -2）
await ev(`__nav('待办事情清单') || __nav('今日待办')`); await sleep(800);
for (let r = 0; r < rounds; r++) {
  const since = await ev(`performance.now()`);
  const both = await ev(`(() => { const li = document.querySelector('.nt-row:not(.nt-row-done):not([data-leaving])') || document.querySelector('.task-card'); if (!li) return [-2, -2]; const box = li.querySelector('.nt-check input, .task-card-check input'); if (!box) return [-3, -3];
    const t0 = performance.now(); let fb = -1;
    const p = __clickUntil(box, () => { if (fb < 0 && (box.checked || li.dataset.leaving === 'true' || box.disabled)) fb = performance.now() - t0; return !li.isConnected; });
    return p.then((ms) => [fb, ms]); })()`);
  out.task_feedback_ms.push(Math.round(both[0]));
  const ms = both[1];
  out.task_complete_ms.push(Math.round(ms));
  await sleep(1500); out.blocked_ms.push(await ev(`__blocked(${since})`));
}
console.log(JSON.stringify(out));
ws.close(); chrome.kill();
