/**
 * Turns an exception from a route into the response the client sees.
 *
 * Database errors carry the SQL text and bound parameters in their message
 * (Drizzle's "Failed query: select ... params: ..."), and Node system errors
 * carry file paths. Neither goes to the client: they get a short message and
 * the full error goes to the server log. Errors thrown on purpose by the
 * services (plain Error with a readable message) still pass through, because
 * the board shows those to the user.
 */
import { HttpError } from "../requestGuard.ts";

export type ErrorResponse = {
  status: number;
  body: { ok: false; code?: string; message: string };
};

/** Postgres SQLSTATE of a database error, looking through Drizzle's wrapper. */
export function pgErrorCode(err: unknown): string | undefined {
  let cur: unknown = err;
  for (let depth = 0; cur && depth < 4; depth += 1) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

function isDbError(err: unknown): boolean {
  if (pgErrorCode(err)) return true;
  const name = (err as { constructor?: { name?: string } } | null)?.constructor?.name;
  return name === "DrizzleQueryError" || /^Failed query:/.test(String((err as Error)?.message));
}

/** Node system errors: ENOENT, EACCES, ECONNREFUSED… (messages hold paths / hosts). */
function isSystemError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^E[A-Z]+$/.test(code);
}

function causeMessage(err: unknown): string {
  const cause = (err as { cause?: unknown } | null)?.cause;
  return String((cause as Error | undefined)?.message || (err as Error)?.message || err);
}

export function errorResponse(
  err: unknown,
  opts: { fallbackStatus?: number; log?: (msg: string, err: unknown) => void } = {},
): ErrorResponse {
  const log = opts.log ?? ((msg, e) => console.error(msg, e));
  if (err instanceof HttpError) {
    return { status: err.status, body: { ok: false, code: err.code, message: err.message } };
  }
  if (isDbError(err)) {
    const code = pgErrorCode(err);
    // 22P02 invalid_text_representation: a malformed id or value in the request.
    if (code === "22P02") {
      return /type uuid/.test(causeMessage(err))
        ? { status: 404, body: { ok: false, code: "not_found", message: "找不到这条记录（编号格式不对）" } }
        : { status: 400, body: { ok: false, code: "invalid_value", message: "请求里有字段格式不对" } };
    }
    log("[api] database error", err);
    return {
      status: 500,
      body: { ok: false, code: "internal", message: "服务端内部错误，详情见服务端日志" },
    };
  }
  if (isSystemError(err)) {
    log("[api] system error", err);
    return {
      status: 500,
      body: { ok: false, code: "internal", message: "服务端内部错误，详情见服务端日志" },
    };
  }
  return {
    status: opts.fallbackStatus ?? 500,
    body: { ok: false, message: err instanceof Error ? err.message : String(err) },
  };
}
