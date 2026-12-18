/**
 * Fire N mixed requests at once (reads + writes) and report errors and p50/p95.
 *   API_BASE=http://127.0.0.1:43125 node scripts/perf/burst.mjs [N=200]
 * Writes real rows (events, tasks, orders): use a seeded scratch data dir.
 */
const B = process.env.API_BASE || "http://127.0.0.1:43125";
const orders = (await (await fetch(B + "/api/orders")).json()).orders;
const pick = () => orders[Math.floor(Math.random() * orders.length)];
const jobs = [];
const N = Number(process.argv[2] || 200);
for (let i = 0; i < N; i++) {
  const o = pick(), r = i % 10;
  const p = o.packages[0]?.id;
  const spec =
    r === 0 ? ["GET", "/api/orders"] :
    r < 4 ? ["GET", `/api/orders/${o.id}`] :
    r < 6 ? ["POST", `/api/packages/${p}/events`, { occurredAt: new Date().toISOString(), summary: "burst" }] :
    r < 7 ? ["PATCH", `/api/orders/${o.id}`, { notes: "burst " + i }] :
    r < 8 ? ["POST", "/api/tasks", { title: "burst " + i }] :
    r < 9 ? ["POST", "/api/orders", { platform: "Mercari", orderNo: "BURST-" + i + "-" + Date.now(), items: [{ name: "x" }], package: { trackingNo: "B" + i + Date.now() } }] :
            ["GET", "/api/review-items?status=open"];
  jobs.push(spec);
}
const t0 = performance.now();
const res = await Promise.all(jobs.map(async ([m, path, body]) => {
  const t = performance.now();
  try {
    const r = await fetch(B + path, { method: m, headers: body ? { "Content-Type": "application/json", "Accept-Encoding": "gzip" } : { "Accept-Encoding": "gzip" }, body: body ? JSON.stringify(body) : undefined });
    await r.arrayBuffer();
    return { kind: m + " " + path.replace(/[0-9a-f-]{36}/g, ":id").replace(/\?.*/, ""), ms: performance.now() - t, status: r.status };
  } catch (e) { return { kind: m + " " + path, ms: performance.now() - t, status: "ERR " + e.message }; }
}));
const wall = performance.now() - t0;
const bad = res.filter((r) => typeof r.status !== "number" || r.status >= 500);
const q = (a, p) => a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];
const by = {};
for (const r of res) (by[r.kind] ||= []).push(r.ms);
console.log(`${N} concurrent requests, wall ${Math.round(wall)} ms, 5xx/errors: ${bad.length}`, bad.slice(0, 3));
for (const [k, v] of Object.entries(by)) console.log(`  ${k.padEnd(36)} n=${String(v.length).padStart(3)}  p50 ${String(Math.round(q(v, 0.5))).padStart(5)} ms  p95 ${String(Math.round(q(v, 0.95))).padStart(5)} ms`);
const codes = {}; for (const r of res) codes[r.status] = (codes[r.status] || 0) + 1; console.log("  status codes:", codes);
