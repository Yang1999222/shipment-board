/**
 * Notion 待办：读一个数据库里没完成的页面，改完成和日期。和已撤下的「Notion 台账镜像」无关。
 *
 * - 用内部集成的令牌；数据库要在 Notion 里先「连接」给这个集成。
 * - 栏目自己认：标题；「状态」类型优先，没有就用勾选框当完成；日期栏当截止（可以没有）。
 * - 版本写死 2026-03-11：再新的版本默认只返回标题，要另外点名要哪些栏。
 */
import { requestJson } from "./http.ts";
import { readTaskSync } from "./store.ts";
import { cleanTitle, httpsUrl, isDay, TaskSyncError, type RemoteDue, type RemoteTask, type TaskConnector } from "./types.ts";

const NAME = " Notion";
const apiBase = () => (process.env.NOTION_API_BASE || "https://api.notion.com").replace(/\/+$/, "");

async function api(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const r = await requestJson(NAME, `${apiBase()}/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "notion-version": "2026-03-11", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (r.status === 401) throw new TaskSyncError("Notion 令牌不对或已停用，重新填一次", true);
  return r;
}

const UNSEEN = "看不到这个数据库：在 Notion 里打开它，右上角 ⋯ →「连接」，加上你的集成";
const fail = (what: string, r: { status: number; json: any }) =>
  new TaskSyncError(r.status === 403 ? `Notion 集成没有${what}的权限：在集成设置里打开「读取内容」和「更新内容」` : `Notion ${what}失败（${r.status}：${String(r.json.message || "").slice(0, 160)}）`);

/** 数据库链接或编号 → 编号。 */
export function notionDatabaseIdFrom(input: string): string | null {
  const s = input.trim();
  let path = s;
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (!/(^|\.)notion\.(so|site|com)$/.test(u.hostname)) return null;
      path = u.pathname.split("/").pop() || "";
    } catch {
      return null;
    }
  }
  const m = /([0-9a-f]{32})$/i.exec(path.replace(/-/g, ""));
  return m ? m[1]!.toLowerCase() : null;
}

type Fields = {
  source: string;
  title: string;
  done: { name: string; type: "status"; finished: string[]; restart: string } | { name: string; type: "checkbox" };
  due: string | null;
};

const best = (names: string[], like: RegExp) => names.find((n) => like.test(n)) ?? names[0] ?? null;

function readFields(source: string, props: Record<string, any>): Fields {
  const of = (type: string) => Object.keys(props).filter((k) => props[k]?.type === type);
  const status = best(of("status"), /状态|status/i);
  const check = best(of("checkbox"), /完成|done|complete/i);
  const due = best(of("date"), /截止|到期|due|deadline/i);
  let done: Fields["done"];
  if (status) {
    const { options = [], groups = [] } = props[status].status ?? {};
    const nameOf = (id: string) => options.find((o: any) => o.id === id)?.name as string | undefined;
    const inGroup = (g: any) => (g?.option_ids ?? []).map(nameOf).filter(Boolean) as string[];
    const finished = inGroup(groups.find((g: any) => /complete|完成/i.test(g.name)) ?? groups.at(-1));
    const restart = inGroup(groups[0])[0];
    if (!finished.length || !restart) throw new TaskSyncError("Notion 的状态栏里要有「没开始」和「完成」两组选项");
    done = { name: status, type: "status", finished, restart };
  } else if (check) done = { name: check, type: "checkbox" };
  else throw new TaskSyncError("Notion 数据库里要有一栏「状态」或「勾选框」，看板才知道完成了没有");
  return { source, title: of("title")[0] ?? "", done, due };
}

/** 数据库的名字和用哪几栏。一个数据库下有多个数据源时用第一个。 */
export async function inspectNotion(token: string, databaseId: string): Promise<{ name: string; fields: Fields }> {
  const db = await api(token, "GET", `/databases/${databaseId}`);
  if (db.status === 404) throw new TaskSyncError(UNSEEN);
  if (db.status !== 200) throw fail("读取数据库", db);
  const source = db.json.data_sources?.[0]?.id;
  if (!source) throw new TaskSyncError(UNSEEN);
  const ds = await api(token, "GET", `/data_sources/${source}`);
  if (ds.status !== 200) throw fail("读取数据库", ds);
  const name = (db.json.title ?? []).map((t: any) => t.plain_text).join("") || db.json.data_sources[0].name || "没有名字的数据库";
  return { name: String(name).slice(0, 200), fields: readFields(String(source), ds.json.properties ?? {}) };
}

function toTask(page: any, f: Fields): RemoteTask {
  const p = page.properties ?? {};
  const start = f.due ? p[f.due]?.date?.start : null;
  const done = f.done.type === "status" ? f.done.finished.includes(p[f.done.name]?.status?.name) : p[f.done.name]?.checkbox === true;
  let due: RemoteDue = null;
  if (typeof start === "string") due = isDay(start) ? start : Number.isNaN(Date.parse(start)) ? null : new Date(start).toISOString();
  return {
    id: String(page.id),
    container: null,
    title: cleanTitle((p[f.title]?.title ?? []).map((t: any) => t.plain_text).join("")),
    done,
    due,
    url: httpsUrl(page.url),
  };
}

export function notionConnector(): TaskConnector {
  const { token, databaseId } = readTaskSync().notion;
  if (!token || !databaseId) throw new TaskSyncError("先填 Notion 的令牌和数据库", true);
  let fields: Promise<Fields> | null = null;
  const load = () => (fields ??= inspectNotion(token, databaseId).then((r) => r.fields));
  const patch = async (what: string, id: string, name: string, value: unknown) => {
    const r = await api(token, "PATCH", `/pages/${encodeURIComponent(id)}`, { properties: { [name]: value } });
    if (r.status !== 200) throw fail(what, r);
  };
  return {
    provider: "notion",
    async listOpen(max) {
      const f = await load();
      const filter =
        f.done.type === "status"
          ? { and: f.done.finished.map((name) => ({ property: f.done.name, status: { does_not_equal: name } })) }
          : { property: f.done.name, checkbox: { equals: false } };
      const tasks: RemoteTask[] = [];
      let cursor: string | undefined;
      do {
        const r = await api(token, "POST", `/data_sources/${f.source}/query`, { filter, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
        if (r.status !== 200) throw fail("读取待办", r);
        tasks.push(...(r.json.results ?? []).filter((p: any) => p.object === "page").map((p: any) => toTask(p, f)));
        cursor = r.json.has_more ? r.json.next_cursor : undefined;
      } while (cursor && tasks.length < max);
      return { tasks: tasks.slice(0, max), more: Boolean(cursor) || tasks.length > max };
    },
    async get(ref) {
      const r = await api(token, "GET", `/pages/${encodeURIComponent(ref.id)}`);
      if (r.status === 404 || r.json.in_trash) return null;
      if (r.status !== 200) throw fail("读取待办", r);
      return toTask(r.json, await load());
    },
    async setDone(ref, done) {
      const { done: d } = await load();
      await patch("改完成状态", ref.id, d.name, d.type === "status" ? { status: { name: done ? d.finished[0] : d.restart } } : { checkbox: done });
    },
    async setDue(ref, due) {
      const f = await load();
      if (!f.due) return undefined;
      await patch("改日期", ref.id, f.due, { date: due ? { start: due } : null });
      return due;
    },
  };
}
