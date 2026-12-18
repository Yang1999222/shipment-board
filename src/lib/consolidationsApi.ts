import { boardFetch } from "./boardFetch.ts";

export type ConsolidationCreateResult = {
  ok: boolean;
  message?: string;
  consolidationId?: string;
  outboundPackageId?: string;
  outboundPackageIds?: string[];
  parentPackageId?: string;
  orderIds?: string[];
};

export async function createServerConsolidation(input: {
  inboundPackageIds: string[];
  outbound: { carrier?: string; trackingNo?: string; stage?: string };
  forwarder?: string;
  consolidationNo?: string;
}): Promise<ConsolidationCreateResult> {
  const res = await boardFetch("/api/consolidations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  try {
    const data = (await res.json()) as ConsolidationCreateResult;
    if (!res.ok) {
      return {
        ok: false,
        message: data.message || `合箱失败（HTTP ${res.status}）`,
      };
    }
    return data;
  } catch {
    return { ok: false, message: `合箱失败（HTTP ${res.status}）` };
  }
}

export async function createServerSplit(input: {
  parentPackageId: string;
  parts: Array<{ carrier?: string; trackingNo?: string; stage?: string }>;
  forwarder?: string;
  consolidationNo?: string;
}): Promise<ConsolidationCreateResult> {
  const res = await boardFetch("/api/consolidations/split", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  try {
    const data = (await res.json()) as ConsolidationCreateResult;
    if (!res.ok) {
      return {
        ok: false,
        message: data.message || `拆箱失败（HTTP ${res.status}）`,
      };
    }
    return data;
  } catch {
    return { ok: false, message: `拆箱失败（HTTP ${res.status}）` };
  }
}
