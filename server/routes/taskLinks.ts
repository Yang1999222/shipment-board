/**
 * 待办关联文档（v2.8.0）。
 *
 *   GET    /api/task-links?taskIds=a,b      → {links}
 *   POST   /api/tasks/:id/links             {urls?: string[], files?: DriveFile[]} → {links}
 *   DELETE /api/task-links/:id
 */
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { addTaskLinks, listTaskLinks, removeTaskLink, type AddLinkInput } from "../services/taskLinks.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const taskLinkRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/task-links",
    handle: async ({ res, url, db }) => {
      const raw = url.searchParams.get("taskIds");
      const ids = raw === null ? undefined : raw.split(",").map((s) => s.trim()).filter((s) => UUID.test(s)).slice(0, 500);
      send(res, 200, { ok: true, links: await listTaskLinks(db, ids) });
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/tasks\/([^/]+)\/links$/,
    handle: async ({ req, res, db, match }) => {
      const taskId = match[1]!;
      if (!UUID.test(taskId)) {
        send(res, 404, { ok: false, code: "not_found", message: "待办不存在" });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      const inputs: AddLinkInput[] = [];
      if (Array.isArray(body.urls)) for (const u of body.urls) inputs.push({ url: String(u) });
      if (Array.isArray(body.files)) {
        for (const f of body.files) {
          if (f && typeof f === "object") inputs.push({ file: f as never });
        }
      }
      if (!inputs.length || inputs.length > 20) {
        send(res, 400, { ok: false, code: "invalid_field", message: "要关联 1–20 个文档" });
        return;
      }
      const r = await addTaskLinks(db, taskId, inputs);
      if (!r.ok) {
        send(res, r.status, r);
        return;
      }
      send(res, 200, r);
    },
  },
  {
    method: "DELETE",
    pattern: /^\/api\/task-links\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      const ok = UUID.test(id) && (await removeTaskLink(db, id));
      send(res, ok ? 200 : 404, ok ? { ok: true } : { ok: false, code: "not_found", message: "关联不存在" });
    },
  },
];
