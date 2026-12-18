/**
 * Drive the board in headless Chrome (DevTools protocol) and time interactions.
 *   UI_URL=http://127.0.0.1:43125/ node scripts/perf/ui-bench.mjs [cpuThrottle=1] [net|prof]
 * Needs Chrome (CHROME=path to override). Prints one JSON line:
 *   html_to_data_ms   HTML received → first shipment card on the home board
 *   type_per_key_ms   each search keystroke → next painted frame
 *   sync_refresh_*    main-thread blocking after clicking 立刻同步
 *   long_task_*       PerformanceObserver long tasks (> 50 ms)
 * `net` also lists /api requests; `prof` prints a CPU profile of the typing.
 */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const throttle = Number(process.argv[2] || 1);
const PORT = 9333 + Math.floor(Math.random() * 500);
const prof = mkdtempSync(join(tmpdir(), "perf-ui-"));
const chrome = spawn(process.env.CHROME || "google-chrome", ["--headless=new", "--no-sandbox", `--user-data-dir=${prof}`, `--remote-debugging-port=${PORT}`, "--window-size=1440,1000", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.find((t) => t.type === "page")) break; } catch {} await sleep(200); }
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0; const pending = new Map();
const net = new Map();
ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  if (d.method === "Network.requestWillBeSent" && d.params.request.url.includes("/api/")) net.set(d.params.requestId, { url: d.params.request.method + " " + d.params.request.url.replace(/^.*?\/api/, "/api"), t: d.params.timestamp });
  if (d.method === "Network.loadingFinished" && net.has(d.params.requestId)) { const n = net.get(d.params.requestId); n.ms = Math.round((d.params.timestamp - n.t) * 1000); n.kb = Math.round(d.params.encodedDataLength / 1024); }
});
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await cdp("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400)); return r.result?.result?.value; };
await cdp("Page.enable"); await cdp("Network.enable"); await cdp("Runtime.enable");
await cdp("Emulation.setCPUThrottlingRate", { rate: throttle });
// helper installed on every page: time from action to next painted frame
const HELP = `window.__t = (fn) => new Promise((res) => { const t0 = performance.now(); fn(); requestAnimationFrame(() => setTimeout(() => res(performance.now() - t0), 0)); });
window.__lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(e.duration); }).observe({ type: "longtask", buffered: true });
window.__dataAt = 0; new MutationObserver(() => { if (window.__dataAt) return; if (document.querySelector('.home-kanban-card')) window.__dataAt = performance.now(); }).observe(document, { subtree: true, childList: true, characterData: true });
window.__nav = (label) => { const b = [...document.querySelectorAll('.board-nav-item')].find((x) => x.querySelector('.board-nav-label')?.textContent.trim() === label); b && b.click(); return !!b; };
window.__type = (el, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); };`;
await cdp("Page.addScriptToEvaluateOnNewDocument", { source: HELP });
await ev(`localStorage.clear()`).catch(() => {});
await cdp("Page.navigate", { url: process.env.UI_URL || "http://127.0.0.1:43123/" });
let loaded = 0;
const evQuick = (expr) => Promise.race([cdp("Runtime.evaluate", { expression: expr, returnByValue: true }).then((r) => r.result?.result?.value), sleep(300).then(() => 0)]);
for (let i = 0; i < 1200; i++) {
  const n = await evQuick(`document.querySelectorAll('.home-kanban-card').length`).catch(() => 0);
  if (n > 0) { await sleep(100); loaded = await evQuick(`window.__dataAt - performance.getEntriesByType('navigation')[0].responseEnd`); break; }
  await sleep(20);
}
await sleep(Number(process.env.SETTLE_MS || 1500)); // let the on-load daily sync + second order fetch settle
const out = { throttle, html_to_data_ms: loaded };
out.open_ledger_ms = await ev(`__t(() => __nav('清单'))`);
await sleep(300);
const typing = [];
if (process.argv[3] === "prof") { await cdp("Profiler.enable"); await cdp("Profiler.setSamplingInterval", { interval: 200 }); await cdp("Profiler.start"); }
for (const v of ["E", "EL", "ELE", "ELEC", "ELECO", "ELECOM"]) typing.push(await ev(`__t(() => __type(document.getElementById('board-search-input'), ${JSON.stringify(v)}))`));
out.type_per_key_ms = typing.map(Math.round);
if (process.argv[3] === "prof") {
  const { result } = await cdp("Profiler.stop"); const p = result.profile;
  const byId = new Map(p.nodes.map((n) => [n.id, n])); const self = new Map();
  const dt = p.timeDeltas; for (let i = 0; i < p.samples.length; i++) { const n = byId.get(p.samples[i]); const cf = n.callFrame; const k = `${cf.functionName || "(anon)"} ${cf.url.split("/").pop().split("?")[0]}:${cf.lineNumber + 1}`; self.set(k, (self.get(k) || 0) + (dt[i] || 0) / 1000); }
  console.log([...self.entries()].filter(([k]) => !/^\((idle|program|garbage)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => v.toFixed(1).padStart(8) + " ms  " + k).join("\n"));
}
out.clear_search_ms = await ev(`__t(() => __type(document.getElementById('board-search-input'), ''))`);
await sleep(200);
out.next_page_ms = await ev(`__t(() => { const b = [...document.querySelectorAll('button')].find(x => /下一页|›|>/.test(x.textContent) && !x.disabled && x.closest('.pager, .pagination, .pagination-bar, nav')); (b || {click(){}}).click(); })`);
await sleep(200);
out.open_detail_ms = await ev(`__t(() => { const r = document.querySelector('.ledger-table .summary-link, .summary-detail-link, [data-shipment-id]'); r && r.click(); })`);
await sleep(300);
out.back_ms = await ev(`__t(() => { const b = [...document.querySelectorAll('button')].find(x => /返回/.test(x.textContent) || x.getAttribute('aria-label')?.includes('返回')); b && b.click(); })`);
await sleep(300);
out.go_home_ms = await ev(`__t(() => __nav('主界面'))`);
await sleep(300);
const lt = await ev(`window.__lt`);
await ev(`window.__lt = []`);
await ev(`(() => { const b = [...document.querySelectorAll('button')].find(x => /^↻?\\s*立(刻|即)同步$/.test(x.textContent.trim())); b && b.click(); return !!b })()`);
await sleep(4000);
const lt2 = await ev(`window.__lt`);
out.sync_refresh_blocked_ms = Math.round(lt2.reduce((a, b) => a + b, 0)); out.sync_refresh_max_task_ms = Math.round(Math.max(0, ...lt2));
out.long_tasks = lt.length; out.long_task_total_ms = Math.round(lt.reduce((a, b) => a + b, 0)); out.long_task_max_ms = Math.round(Math.max(0, ...lt));
out.dom_nodes = await ev(`document.getElementsByTagName('*').length`);
out.js_heap_mb = Math.round((await ev(`performance.memory ? performance.memory.usedJSHeapSize : 0`)) / 1048576);
for (const k of Object.keys(out)) if (typeof out[k] === "number") out[k] = Math.round(out[k]);
console.log(JSON.stringify(out));
if (process.argv[3] === "net") for (const n of net.values()) console.log(String(n.ms).padStart(7), "ms", String(n.kb ?? "?").padStart(5), "KB ", n.url.slice(0, 90));
ws.close(); chrome.kill();
