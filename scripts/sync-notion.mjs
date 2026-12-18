#!/usr/bin/env node
/**
 * 从 Notion「购物物流订单」拉取数据，写入 data/orders-snapshot.json（可 NOTION_SNAPSHOT_PATH）。
 *
 * 需要环境变量：
 *   NOTION_TOKEN          Notion Internal Integration 密钥
 *   NOTION_DATABASE_ID    必填，你的「购物物流订单」数据库 ID
 *   NOTION_SNAPSHOT_PATH  可选；默认仓库 data/orders-snapshot.json（不写 src/）
 *
 * 用法：
 *   export NOTION_TOKEN=secret_xxx
 *   npm run sync:notion
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DATABASE_ID = String(process.env.NOTION_DATABASE_ID || "").trim();
const TOKEN = process.env.NOTION_TOKEN;

if (!DATABASE_ID) {
  console.error("缺少 NOTION_DATABASE_ID：在 .env 里写上你的 Notion 数据库 ID。");
  process.exit(1);
}

if (!TOKEN) {
  console.error(
    "缺少 NOTION_TOKEN。在 Notion 创建 Internal Integration，分享该数据库后：\n  export NOTION_TOKEN=secret_xxx\n  npm run sync:notion",
  );
  process.exit(1);
}

const STATUS_META = {
  待发货: { tone: "neutral", filterTag: "active", pct: 20 },
  运输中: { tone: "accent", filterTag: "active", pct: 55 },
  待取件: { tone: "warning", filterTag: "active", pct: 85 },
  已签收: { tone: "success", filterTag: "done", pct: 100 },
  已取消: { tone: "neutral", filterTag: "done", pct: 0 },
  待核实: { tone: "danger", filterTag: "watch", pct: 40 },
};

function plain(rich) {
  if (!rich) return "";
  if (typeof rich === "string") return rich;
  if (!Array.isArray(rich)) return "";
  return rich.map((t) => t.plain_text || "").join("");
}

function prop(page, name) {
  return page.properties?.[name];
}

function textProp(page, name) {
  const p = prop(page, name);
  if (!p) return "";
  if (p.type === "title") return plain(p.title);
  if (p.type === "rich_text") return plain(p.rich_text);
  if (p.type === "select") return p.select?.name || "";
  if (p.type === "url") return p.url || "";
  if (p.type === "number") return p.number;
  if (p.type === "date") return p.date?.start || "";
  return "";
}

function shanghaiLabel(iso) {
  if (!iso) return "";
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso;
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .format(dt)
      .replace(" ", " ");
  } catch {
    return iso;
  }
}

function formatAmount(amount, currency) {
  if (amount === null || amount === undefined || amount === "") return "";
  const cur = currency || "";
  return `${cur} ${amount}`.trim();
}

function parseSteps(note, status) {
  const steps = [];
  if (note) {
    for (const raw of note.split(/\n+/)) {
      const line = raw.trim();
      if (!line) continue;
      if (/^(逐票进展|关键事件|收货地址|⚠)/.test(line)) continue;
      if (line.includes("：") && !line.startsWith("http")) {
        const [title, ...rest] = line.split("：");
        const detail = rest.join("：").trim();
        if (title && title.length < 80) {
          steps.push({
            title: title.trim(),
            ...(detail ? { detail } : {}),
            state: "done",
          });
        }
      }
    }
  }
  if (!steps.length) {
    if (status === "已取消") return [{ title: "已取消", state: "done" }];
    if (status === "待核实") {
      return [
        {
          title: "待核实",
          detail: "信息缺失或冲突，需人工确认",
          state: "current",
        },
      ];
    }
    const pipeline = ["下单/同步", "运输中", "待取件", "已签收"];
    const cur = { 待发货: 0, 运输中: 1, 待取件: 2, 已签收: 3 }[status] ?? 1;
    return pipeline.map((title, i) => {
      let state = "pending";
      if (status === "已签收" || i < cur) state = "done";
      else if (i === cur) state = "current";
      return { title, state };
    });
  }
  for (const s of steps) s.state = "done";
  if (status !== "已签收" && steps.length) steps[steps.length - 1].state = "current";
  return steps;
}

async function notion(path, body) {
  const res = await fetch(`https://api.notion.com/v1${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Notion-Version": "2022-06-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Notion API ${res.status}: ${text}`);
  }
  return res.json();
}

async function fetchAllPages() {
  const pages = [];
  let cursor;
  do {
    const data = await notion(`/databases/${DATABASE_ID}/query`, {
      page_size: 100,
      start_cursor: cursor,
      sorts: [{ property: "同步时间", direction: "descending" }],
    });
    pages.push(...data.results);
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  return pages;
}

function mapPage(page) {
  const status = textProp(page, "订单状态") || "待核实";
  const meta = STATUS_META[status] || STATUS_META["待核实"];
  const tracking = String(textProp(page, "运单号") || "").trim();
  const orderId = String(textProp(page, "订单号") || "").trim();
  const pageId = page.id.replaceAll("-", "");
  const sid = tracking
    ? tracking.split(",")[0].trim()
    : orderId || pageId;
  const name = String(textProp(page, "商品名称") || "未命名").trim();
  const short = name.length <= 42 ? name : `${name.slice(0, 41)}…`;
  const carrier = String(textProp(page, "物流公司") || "").trim();
  const carrierDisp =
    carrier && tracking
      ? `${carrier} · ${tracking}`
      : carrier || tracking || "—";
  const currency = textProp(page, "币种") || "";
  const amountRaw = prop(page, "金额")?.number;
  const note = String(textProp(page, "备注") || "").trim();
  const syncedAt = textProp(page, "同步时间");
  const eventAt = textProp(page, "物流事件时间");
  const eta = textProp(page, "预计送达日期");
  const notionUrl = page.url?.replace("www.notion.so", "app.notion.com") || "";

  return {
    id: sid,
    pageId,
    notionUrl,
    name: short,
    item: name,
    platform: String(textProp(page, "购物平台") || "—").trim() || "—",
    orderId,
    carrier: carrierDisp,
    trackingNo: tracking,
    status,
    tone: meta.tone,
    filterTag: meta.filterTag,
    pct: meta.pct,
    latest: String(textProp(page, "最新进展") || "").trim() || "暂无最新进展",
    eventAt: shanghaiLabel(eventAt),
    eta: eta || "",
    amount: formatAmount(amountRaw, currency),
    orderedAt: textProp(page, "下单日期") || "",
    note,
    mailUrl: String(textProp(page, "原邮件链接") || "").trim(),
    steps: parseSteps(note, status),
    _syncedAt: syncedAt || "",
  };
}

const pages = await fetchAllPages();
const orders = pages.map(mapPage);
const seen = new Map();
for (const o of orders) {
  const n = seen.get(o.id) || 0;
  if (n) o.id = `${o.id}#${n + 1}`;
  seen.set(o.id.split("#")[0], n + 1);
}

let maxSync = "";
for (const o of orders) {
  if (o._syncedAt > maxSync) maxSync = o._syncedAt;
  delete o._syncedAt;
}

const asOfLabel = maxSync
  ? `${shanghaiLabel(maxSync)} 北京时间`
  : "快照时间未知";

const payload = {
  source: "Notion · 购物物流订单",
  sourceUrl: `https://app.notion.com/p/${DATABASE_ID}`,
  databaseId: DATABASE_ID,
  dataSourceId: String(process.env.NOTION_DATA_SOURCE_ID || "").trim() || null,
  syncedAt: maxSync,
  asOfLabel,
  orders,
};

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fromEnv = String(process.env.NOTION_SNAPSHOT_PATH || "").trim();
const out = fromEnv
  ? resolve(fromEnv)
  : join(root, "data", "orders-snapshot.json");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
console.log(`已写入 ${orders.length} 票 → ${out}`);
console.log(`快照：${asOfLabel}`);
