/** 成员 (v1.7.0): server/routes/members.ts. */
import { boardFetch } from "./boardFetch.ts";

/** helper = 帮手（v3.1）：能管库存和卖出，看不到成本和利润；服务端保证，页面只是不显示。 */
export type MemberRole = "admin" | "member" | "helper";

export type Me = {
  kind: "local" | "admin" | "member";
  id?: string;
  name: string;
  role: MemberRole;
};

export type Member = {
  id: string;
  name: string;
  role: MemberRole;
  disabled: boolean;
  createdAt: string;
  passwordChangedAt: string;
};

type Result<T> = ({ ok: true } & T) | { ok: false; code?: string; message: string };

async function call<T>(path: string, init?: RequestInit): Promise<Result<T>> {
  try {
    const res = await boardFetch(path, {
      cache: "no-store",
      ...init,
      headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok && body.ok !== false) return { ok: true, ...(body as T) };
    return {
      ok: false,
      code: typeof body.code === "string" ? body.code : undefined,
      message: typeof body.message === "string" ? body.message : `请求失败（${res.status}）`,
    };
  } catch {
    return { ok: false, message: "连不上看板，请确认看板还开着" };
  }
}

export async function fetchMe(): Promise<Me | null> {
  const r = await call<{ user: Me }>("/api/me");
  return r.ok ? r.user : null;
}

export function fetchMembers() {
  return call<{ enabled: boolean; members: Member[] }>("/api/members");
}

export function addMember(input: { name: string; password: string; role: MemberRole }) {
  return call<{ member: Member }>("/api/members", { method: "POST", body: JSON.stringify(input) });
}

export function changeMember(
  id: string,
  input: Partial<{ name: string; password: string; role: MemberRole; disabled: boolean }>,
) {
  return call<{ member: Member }>(`/api/members/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) });
}

export function renameMe(name: string) {
  return call<{ user: Me }>("/api/me", { method: "PATCH", body: JSON.stringify({ name }) });
}

export function changeMyPassword(current: string, next: string) {
  return call<{ message: string }>("/api/me/password", {
    method: "PUT",
    body: JSON.stringify({ current, next }),
  });
}
