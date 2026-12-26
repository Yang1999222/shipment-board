/**
 * 逐页打开（v2.17.1 起提交；第八轮用过同样的做法）：从主界面依次点开侧栏每一页，记
 *   frame_ms  点击 → 页面框架画到屏幕上（不再是「加载中…」）
 *   full_ms   点击 → 内容画出九成（按元素数算），列表这时已经看得到
 *   open_ms   点击 → 请求都回来、主线程空下来（最后一个请求 / 长任务结束的时间）
 *   long_ms   这期间 > 50 ms 的长任务合计；max_ms 是其中最长的一个（期间点别的要等这么久）
 *   nodes     页面元素数
 *   api       这期间发出的 /api 请求数
 * 第 1 轮是刷新后第一次打开，和后面几轮（页面还留在后台）差得多，分两张表记。
 *   UI_URL=http://127.0.0.1:43125/ node scripts/perf/page-bench.mjs [cpuThrottle=4] [rounds=3] [页面名过滤]
 * 只读，不写数据；要先 `npm run build` 并用生产模式起服务（见 docs/PERF.md）。
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const throttle = Number(process.argv[2] || 4);
const rounds = Number(process.argv[3] || 3);
const only = process.argv[4] ? new RegExp(process.argv[4]) : null;
const URL_ = process.env.UI_URL || "http://127.0.0.1:43125/";
const PORT = 9400 + Math.floor(Math.random() * 400);
const prof = mkdtempSync(join(tmpdir(), "perf-page-"));
const chrome = spawn(process.env.CHROME || "google-chrome", ["--headless=new", "--no-sandbox", `--user-data-dir=${prof}`, `--remote-debugging-port=${PORT}`, "--window-size=1440,1000", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) {
  try {
    targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    if (targets.find((t) => t.type === "page")) break;
  } catch {}
  await sleep(200);
}
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let seq = 0;
const pending = new Map();
ws.addEventListener("message", (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) {
    pending.get(d.id)(d);
    pending.delete(d.id);
  }
});
const cdp = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;

// 页面里：数进行中的 fetch、记最后结束时间、记长任务。
const PROBE = `(() => {
  const w = window; w.__pb = { inflight: 0, lastNet: 0, api: 0, longs: [] };
  const of = w.fetch.bind(w);
  w.fetch = (...a) => {
    const u = String(a[0] && a[0].url || a[0]);
    if (u.includes('/api/')) w.__pb.api++;
    w.__pb.inflight++;
    return of(...a).finally(() => { w.__pb.inflight--; w.__pb.lastNet = performance.now(); });
  };
  w.__pb.shown = [];
  const main = () => document.getElementById('board-main');
  const size = () => main()?.getElementsByTagName('*').length ?? 0;
  w.__pb.size = size;
  let due = false;
  new MutationObserver(() => {
    if (due || !main()) return;
    due = true;
    requestAnimationFrame(() => {
      const n = size(), busy = [...main().querySelectorAll('.view-loading')].some((x) => x.offsetParent);
      const c = new MessageChannel(); c.port1.onmessage = () => w.__pb.shown.push([performance.now(), n, busy]); c.port2.postMessage(0);
      due = false;
    });
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__pb.longs.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
})()`;

await cdp("Page.enable");
await cdp("Runtime.enable");
await cdp("Page.addScriptToEvaluateOnNewDocument", { source: PROBE });
await cdp("Page.navigate", { url: URL_ });
for (let i = 0; i < 200 && !(await ev(`!!document.querySelector('.board-nav-item')`)); i++) await sleep(200);
await ev(`localStorage.setItem('wuliu-board-view-v1','home'); 1`);
await cdp("Page.navigate", { url: URL_ });
for (let i = 0; i < 200 && !(await ev(`!!document.querySelector('.board-nav-item')`)); i++) await sleep(200);
await sleep(3000);
// v2.60.2：先展开侧栏所有收起的分组，不然「物流与转运 / 费用 / 管理」里的页面测不到。
await ev(`(() => { for (const b of document.querySelectorAll('.board-nav-group-toggle[aria-expanded="false"]')) b.click(); return 1; })()`);
await sleep(500);
const titles = (await ev(`[...new Set([...document.querySelectorAll('.board-nav-item[title]')].map(b => b.getAttribute('title')))]`)).filter((t) => !only || only.test(t));
await cdp("Emulation.setCPUThrottlingRate", { rate: throttle });

/** 点一页，等到请求都回来、300 ms 没有新的长任务。 */
let animating = false;
async function open(title) {
  animating = false;
  const t0 = await ev(`(() => { window.__pb.longs = []; window.__pb.api = 0; window.__pb.lastNet = 0; window.__pb.shown = []; window.__pb.was = window.__pb.size();
    const b = document.querySelector('.board-nav-item[title=' + JSON.stringify(${JSON.stringify(title)}) + ']'); const t = performance.now(); b.click(); return t; })()`);
  const deadline = Date.now() + 30_000;
  for (;;) {
    await sleep(150);
    const s = await ev(`(() => { const p = window.__pb; const lastLong = p.longs.reduce((m, [st, d]) => Math.max(m, st + d), 0);
      return { inflight: p.inflight, lastNet: p.lastNet, lastLong, now: performance.now() }; })()`);
    const last = Math.max(s.lastNet, s.lastLong);
    if ((s.inflight === 0 && s.now - Math.max(last, t0) > 400) || Date.now() > deadline) break;
    // v2.60.2：一直在动的页面（运输地图 3D 地球）等不到空闲：请求都回来 5 秒后就停，记为「动画中」
    if (s.inflight === 0 && s.now - t0 > 5000) { animating = true; break; }
  }
  return ev(`new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => { const p = window.__pb;
    const lastLong = p.longs.reduce((m, [st, d]) => Math.max(m, st + d), 0);
    const end = Math.max(p.lastNet, lastLong, ${t0} + 16);
    const seen = p.shown.filter(([at, , busy]) => at >= ${t0} && !busy), now = p.size(), nearly = Math.min(now, p.was + (now - p.was) * 0.9);
    const since = (x) => Math.round((x ? x[0] : ${t0} + 16) - ${t0});
    res({ frame_ms: since(seen[0]), full_ms: since(seen.find(([, n]) => n >= nearly)), max_ms: Math.round(Math.max(0, ...p.longs.filter(([st]) => st >= ${t0}).map(([, d]) => d))),
      open_ms: Math.round(end - ${t0}), long_ms: Math.round(p.longs.filter(([st]) => st >= ${t0}).reduce((a, [, d]) => a + d, 0)),
      nodes: document.getElementsByTagName('*').length, api: p.api }); })))`).then((m) => ({ ...m, anim: animating }));
}

const results = new Map();
for (let r = 0; r < rounds; r++) {
  for (const t of titles) {
    const m = await open(t);
    if (!results.has(t)) results.set(t, []);
    results.get(t).push(m);
  }
}
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const COLS = ["frame_ms", "full_ms", "open_ms", "long_ms", "max_ms", "nodes", "api"];
for (const [name, pick] of [["第一次打开", (ms) => ms.slice(0, 1)], [`再打开 · ${rounds - 1} 轮中位数`, (ms) => ms.slice(1)]]) {
  if (name !== "第一次打开" && rounds < 2) break;
  console.log(`cpu ×${throttle} · ${name}`);
  console.log(["页面", ...COLS, ""].join("\t"));
  for (const [t, all] of results) {
    const ms = pick(all);
    console.log([t, ...COLS.map((c) => median(ms.map((m) => m[c]))), ms.some((m) => m.anim) ? "动画中（只计前 5 秒）" : ""].join("\t"));
  }
}
chrome.kill("SIGKILL");
await sleep(300);
rmSync(prof, { recursive: true, force: true });
process.exit(0);
