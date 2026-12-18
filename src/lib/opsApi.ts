import { boardFetch } from "./boardFetch.ts";

export async function freezeWritesApi(reason = "g3_cutover") {
  const res = await boardFetch("/api/ops/write-freeze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason, actor: "user" }),
  });
  return (await res.json()) as {
    ok: boolean;
    message?: string;
    freeze?: { reason: string; frozenAt: string };
  };
}

export async function unfreezeWritesApi() {
  const res = await boardFetch("/api/ops/write-unfreeze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return (await res.json()) as { ok: boolean; message?: string };
}
