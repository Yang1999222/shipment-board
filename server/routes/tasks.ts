/** tasks routes (moved verbatim from the old server/index.ts if-chain). */
import { currentActor } from "../identity.ts";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import {
  completeTask,
  createTask,
  findPackageByTracking,
  ignoreTask,
  reopenTask,
  listTasks,
  setTaskKind,
  updateTaskDue,
} from "../services/tasks.ts";
import { isUuid } from "../services/trash.ts";

export const tasksRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/tasks",
    handle: async ({ res, url, db }) => {
      const status = url.searchParams.get("status") || undefined;
      const includeClosed = url.searchParams.get("includeClosed") === "1";
      const rows = await listTasks(db, { status, includeClosed });
      send(res, 200, { ok: true, tasks: rows });
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/tasks",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      // v2.10.0「关联单号」：按单号找到包裹，挂在包裹上。
      let objectType = body.objectType as string | undefined;
      let objectId = body.objectId as string | undefined;
      const trackingNo = typeof body.trackingNo === "string" ? body.trackingNo.trim().slice(0, 80) : "";
      if (trackingNo) {
        const packageId = await findPackageByTracking(db, trackingNo);
        if (!packageId) {
          send(res, 400, { ok: false, code: "tracking_not_found", message: `没找到单号 ${trackingNo} 的包裹` });
          return;
        }
        objectType = "package";
        objectId = packageId;
      }
      const result = await createTask(db, {
        type: String(body.type || "manual"),
        title: String(body.title || ""),
        objectType,
        objectId,
        dueAt: (body.dueAt as string | null | undefined) ?? null,
        kind: body.kind === "work" || body.kind === "goods" ? body.kind : undefined,
        source: (body.source as string | undefined) || "manual",
        actor: currentActor(),
      });
      if (!result.ok) {
        send(res, 400, result);
        return;
      }
      send(res, 201, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/tasks\/([^/]+)\/complete$/,
    handle: async ({ res, db, match }) => {
      const taskComplete = match;
      const result = await completeTask(db, taskComplete[1]!, {
        actor: currentActor(),
      });
      send(res, result.ok ? 200 : 404, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/tasks\/([^/]+)\/ignore$/,
    handle: async ({ res, db, match }) => {
      const taskIgnore = match;
      const result = await ignoreTask(db, taskIgnore[1]!, { actor: currentActor() });
      send(res, result.ok ? 200 : 404, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/tasks\/([^/]+)\/reopen$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        send(res, 404, { ok: false, message: "待办不存在" });
        return;
      }
      const result = await reopenTask(db, id, { actor: currentActor() });
      send(res, result.ok ? 200 : result.status, result);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/tasks\/([^/]+)\/kind$/,
    handle: async ({ req, res, db, match }) => {
      const { kind } = (await readBody(req)) as Record<string, unknown>;
      if (!isUuid(match[1]) || (kind !== "work" && kind !== "goods")) return send(res, 400, { ok: false, message: "待办要么是工作，要么是货物" });
      const result = await setTaskKind(db, match[1], kind, { actor: currentActor() });
      send(res, result.ok ? 200 : 404, result);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/tasks\/([^/]+)\/due$/,
    handle: async ({ req, res, db, match }) => {
      const taskDue = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      const dueAt =
        body.dueAt === null || body.dueAt === ""
          ? null
          : String(body.dueAt || "");
      const result = await updateTaskDue(db, taskDue[1]!, dueAt, {
        actor: currentActor(),
      });
      send(res, result.ok ? 200 : 404, result);
      return;
    },
  },
];
