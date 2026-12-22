/**
 * 回到上个版本：看升级之后过了多久、录了什么，给出「只退代码 / 代码和数据一起退」的建议。
 * 只读：数一数就关，不改数据。
 */
import { createInterface } from "node:readline/promises";

const DAY_MS = 86_400_000;

/** 人录的东西（自动生成的轨迹、汇率、库存件不算）。旧版本没有的表跳过。 */
const ENTERED = [
  ["orders", "订单", "个"],
  ["packages", "包裹", "个"],
  ["consolidations", "合箱", "个"],
  ["cost_entries", "费用", "笔"],
  ["tasks", "待办", "条"],
  ["listings", "上架", "条"],
  ["sales", "卖出", "笔"],
];
/** 后台自动做的，不算人改的。 */
const AUTO_ACTORS = ["system", "poller", "webhook", "mail_job", "notion-poller", "scheduler", "Google 日历"];

/** 备份文件名里的时间就是升级的时间；文件被拷来拷去时，修改时间会变。 */
export function snapshotTime(name, fallback) {
  const m = /-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.tar\.gz/.exec(name);
  return m ? new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : fallback;
}

/**
 * 升级之后录了什么。
 * @returns {Promise<{ added: { label: string, unit: string, count: number }[], changes: number }>}
 */
export async function enteredSince(pg, since) {
  const at = since.toISOString();
  const { rows } = await pg.query("select tablename from pg_tables where schemaname = 'public'");
  const have = new Set(rows.map((r) => r.tablename));
  const count = async (sql, args) => Number((await pg.query(sql, args)).rows[0]?.n ?? 0);
  const added = [];
  for (const [table, label, unit] of ENTERED) {
    if (!have.has(table)) continue;
    const n = await count(`select count(*)::int as n from ${table} where created_at > $1`, [at]);
    if (n) added.push({ label, unit, count: n });
  }
  const changes = have.has("audit_logs")
    ? await count("select count(*)::int as n from audit_logs where created_at > $1 and not (actor = any($2))", [at, AUTO_ACTORS])
    : 0;
  return { added, changes };
}

/** 打开关着的看板的数据库数一数；打不开返回 null。 */
export async function readEntered(pgliteDir, since) {
  try {
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite(pgliteDir);
    try {
      await pg.waitReady;
      return await enteredSince(pg, since);
    } finally {
      await pg.close().catch(() => {});
    }
  } catch {
    return null;
  }
}

/**
 * 录过、改过东西，或者已经用了一天以上：只退代码。刚升级、什么都没录：一起退最干净。
 * @returns {"code" | "both"}
 */
export function suggest(ageMs, entered) {
  if (entered && (entered.added.length || entered.changes)) return "code";
  return ageMs >= DAY_MS ? "code" : "both";
}

/** 接在「到现在」后面。 */
export function ageText(ms) {
  if (ms < 3_600_000) return "不到 1 小时";
  if (ms < DAY_MS) return ` ${Math.floor(ms / 3_600_000)} 小时`;
  return ` ${Math.floor(ms / DAY_MS)} 天`;
}

export function enteredText(entered) {
  if (!entered) return "没能读出升级后录了什么。";
  const parts = entered.added.map((a) => `${a.label} ${a.count} ${a.unit}`);
  if (parts.length) return `升级后新增：${parts.join("、")}。`;
  return entered.changes ? `升级后没有新增，改过 ${entered.changes} 处。` : "升级后没有录入或修改。";
}

/** 窗口里显示的两个选项。 */
export function choiceLines({ target, when, pick, hidden }) {
  const mark = (k) => (pick === k ? "（建议）" : "");
  return [
    `  1  只退代码，数据留着${mark("code")}`,
    `     升级后录的都还在。${hidden ? `v${target} 看不到新版本才有的内容，但没有删，升级回来就能看到。` : ""}`,
    `  2  代码和数据一起退${mark("both")}`,
    `     数据回到 ${when} 升级前的样子，升级后录的会看不到。`,
    "     现在的数据会先另存一份，以后可以在「设置 → 备份与恢复」里换回来。",
  ];
}

/** 「1」「2」以外的都当取消。 */
export function parseChoice(text) {
  const a = String(text).trim();
  return a === "1" || a === "１" ? "code" : a === "2" || a === "２" ? "both" : null;
}

/** @returns {Promise<"code" | "both" | null>} null = 取消；不是人在窗口里操作时也算取消 */
export async function askChoice() {
  if (!process.stdin.isTTY) return null;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return parseChoice(await rl.question("输入 1 或 2 再按回车，直接回车取消："));
  } finally {
    rl.close();
  }
}
