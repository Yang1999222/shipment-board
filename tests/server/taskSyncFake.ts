/** 假的飞书、Notion、Google Tasks（真的走 HTTP）：只认官方文档里写的地址、字段和错误码。 */
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/* eslint-disable @typescript-eslint/no-explicit-any */
const COMPLETE = "Complete";

export async function startFakes() {
  const f = {
    /** 请求记录："PATCH /v1/pages/p1" */
    calls: [] as string[],
    feishu: {
      refresh: "rt-1",
      access: "at-1",
      used: new Set<string>(),
      /** 下一次换令牌回这个错误码 */
      failRefresh: 0,
      noOffline: false,
      tasks: new Map<string, any>(),
      readOnly: new Set<string>(),
      down: 0,
    },
    notion: {
      token: "ntn_demo_token",
      kind: "status" as "status" | "checkbox" | "select",
      pages: new Map<string, any>(),
      shared: true,
      hasDate: true,
    },
    google: { lists: new Map<string, Map<string, any>>([["list-a", new Map()]]) },
  };
  let n = 1;
  const readBody = async (req: IncomingMessage) => {
    let s = "";
    for await (const c of req) s += c;
    return s;
  };

  const feishuToken = (form: URLSearchParams) => {
    const s = f.feishu;
    if (form.get("client_secret") !== "demo-secret-123") return [400, { code: 20002, error: "invalid_client" }];
    if (form.get("grant_type") === "refresh_token") {
      const rt = form.get("refresh_token")!;
      if (s.failRefresh) return [400, { code: s.failRefresh, error: "invalid_grant" }];
      if (s.used.has(rt)) return [400, { code: 20073, error: "invalid_grant" }];
      if (rt !== s.refresh) return [400, { code: 20026, error: "invalid_grant" }];
      s.used.add(rt);
    } else if (form.get("code") !== "good-code" || !form.get("redirect_uri")) return [400, { code: 20003, error: "invalid_grant", error_description: "code not found" }];
    n++;
    s.access = `at-${n}`;
    s.refresh = `rt-${n}`;
    return [200, { code: 0, access_token: s.access, expires_in: 7200, ...(s.noOffline ? {} : { refresh_token: s.refresh, refresh_token_expires_in: 604800 }), token_type: "Bearer" }];
  };

  const feishu = (method: string, url: URL, auth: string, body: any): [number, any] => {
    const s = f.feishu;
    if (s.down) return [s.down, {}];
    if (auth !== `Bearer ${s.access}`) return [400, { code: 99991677, msg: "token expired" }];
    const id = url.pathname.split("/")[5];
    if (!id) {
      const items = [...s.tasks.values()].filter((t) => Number(t.completed_at) === 0);
      const at = Number(url.searchParams.get("page_token") || 0);
      const size = Math.min(Number(url.searchParams.get("page_size")), 2);
      return [200, { code: 0, data: { items: items.slice(at, at + size), has_more: at + size < items.length, page_token: String(at + size) } }];
    }
    const t = s.tasks.get(id);
    if (!t) return [404, { code: 1470404, msg: "task not found" }];
    if (method === "GET") return [200, { code: 0, data: { task: t } }];
    if (s.readOnly.has(id)) return [403, { code: 1470403, msg: "no edit permission" }];
    for (const k of body.update_fields) {
      if (k === "completed_at" && Number(t.completed_at) > 0 && Number(body.task.completed_at) > 0) return [400, { code: 1470400, msg: "already completed" }];
      if (body.task[k] === undefined) delete t[k];
      else t[k] = body.task[k];
    }
    return [200, { code: 0, data: { task: t } }];
  };

  const notion = (method: string, url: URL, headers: IncomingMessage["headers"], body: any): [number, any] => {
    const s = f.notion;
    if (headers.authorization !== `Bearer ${s.token}`) return [401, { message: "API token is invalid." }];
    if (headers["notion-version"] !== "2026-03-11") return [400, { message: "bad version" }];
    const [, , kind, id, action] = url.pathname.split("/");
    if (kind === "databases") return s.shared ? [200, { object: "database", title: [{ plain_text: "DEMO 工作清单" }], data_sources: [{ id: "ds-1", name: "默认" }] }] : [404, { message: "Could not find database" }];
    if (kind === "data_sources" && !action) {
      return [200, { properties: {
        名称: { type: "title", title: {} },
        ...(s.kind === "status"
          ? { 状态: { type: "status", status: { options: [{ id: "a", name: "没开始" }, { id: "b", name: "进行中" }, { id: "c", name: "完成" }, { id: "d", name: "不做了" }], groups: [{ name: "To-do", option_ids: ["a"] }, { name: "In progress", option_ids: ["b"] }, { name: COMPLETE, option_ids: ["c", "d"] }] } } }
          : s.kind === "select"
            ? { 重要: { type: "checkbox", checkbox: {} }, 分类: { type: "select", select: { options: [{ name: "完成" }] } }, 进度: { type: "select", select: { options: [{ name: "待办" }, { name: "在做" }, { name: "已完成" }] } } }
            : { 搞定: { type: "checkbox", checkbox: {} } }),
        ...(s.hasDate ? { 创建日: { type: "date", date: {} }, 截止: { type: "date", date: {} } } : {}),
      } }];
    }
    if (kind === "data_sources") {
      const open = [...s.pages.values()].filter((p) => {
        if (p.in_trash) return false;
        if (body.filter.and) return body.filter.and.every((c: any) => { const type = c.status ? "status" : "select"; return p.properties[c.property]?.[type]?.name !== c[type].does_not_equal; });
        return p.properties[body.filter.property].checkbox === body.filter.checkbox.equals;
      });
      return [200, { object: "list", results: open, has_more: false, next_cursor: null }];
    }
    const p = s.pages.get(id!);
    if (!p) return [404, { message: "Could not find page" }];
    if (method === "PATCH") Object.assign(p.properties, body.properties);
    return [200, p];
  };

  const google = (method: string, url: URL, auth: string, body: any): [number, any] => {
    if (auth !== "Bearer google-at") return [401, {}];
    if (url.pathname === "/tasks/v1/users/@me/lists") return [200, { items: [...f.google.lists.keys()].map((id) => ({ id, title: id })) }];
    const m = /^\/tasks\/v1\/lists\/([^/]+)\/tasks(?:\/([^/]+))?$/.exec(url.pathname)!;
    const list = f.google.lists.get(m[1]!)!;
    if (!m[2]) return [200, { items: [...list.values()].filter((t) => t.status !== "completed" && !t.deleted) }];
    const t = list.get(m[2]);
    if (!t) return [404, {}];
    if (method === "PATCH") {
      Object.assign(t, body);
      if (body.due) t.due = `${body.due.slice(0, 10)}T00:00:00.000Z`;
    }
    return [200, t];
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    const text = await readBody(req);
    const auth = String(req.headers.authorization || "");
    f.calls.push(`${req.method} ${url.pathname}`);
    const out =
      url.pathname === "/oauth/v3/token" ? feishuToken(new URLSearchParams(text))
      : url.pathname.startsWith("/open-apis/") ? feishu(req.method!, url, auth, text && JSON.parse(text))
      : url.pathname.startsWith("/v1/") ? notion(req.method!, url, req.headers, text && JSON.parse(text))
      : google(req.method!, url, auth, text && JSON.parse(text));
    res.writeHead(out[0] as number, { "content-type": "application/json", ...(out[0] === 429 ? { "retry-after": "5" } : {}) }).end(JSON.stringify(out[1]));
  });
  // 默认闲 5 秒就断开；机器忙时建库卡住不止 5 秒，下一次请求正好撞上断掉的连接
  server.keepAliveTimeout = 120_000;
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { f, base, close: () => new Promise((r) => server.close(r)) };
}

export const feishuTask = (guid: string, summary: string, extra: object = {}) => ({ guid, summary, completed_at: "0", url: `https://applink.feishu.cn/client/todo/${guid}`, ...extra });
export const notionPage = (id: string, title: string, props: object) => ({ object: "page", id, in_trash: false, url: `https://www.notion.so/${id}`, properties: { 名称: { title: [{ plain_text: title }] }, ...props } });
