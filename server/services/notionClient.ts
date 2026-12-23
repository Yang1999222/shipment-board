/**
 * Minimal Notion REST client for one-way order mirroring.
 * Injectable so tests can use an in-memory fake without a token.
 */

import { platformKey } from "../../shared/domain/names.ts";

export type NotionPageRef = {
  id: string;
  url?: string;
  properties?: Record<string, unknown>;
};

export type NotionClient = {
  createPage: (input: {
    databaseId: string;
    properties: Record<string, unknown>;
  }) => Promise<NotionPageRef>;
  updatePage: (input: {
    pageId: string;
    properties: Record<string, unknown>;
  }) => Promise<NotionPageRef>;
  findPageByOrderNo: (input: {
    databaseId: string;
    orderNo: string;
    platform?: string | null;
  }) => Promise<NotionPageRef | null>;
};

/** NOTION_DATABASE_ID from .env (read when used: .env loads after this module). No built-in default. */
export function notionDatabaseId(): string {
  return String(process.env.NOTION_DATABASE_ID || "").trim();
}

/** Structured Notion HTTP error — carries Retry-After for §7.3 backoff. */
export class NotionHttpError extends Error {
  status: number;
  retryAfterMs: number | null;

  constructor(status: number, message: string, retryAfterMs: number | null = null) {
    super(`Notion API ${status}: ${message}`);
    this.name = "NotionHttpError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Parse Retry-After header (seconds or HTTP-date) → milliseconds. */
export function parseRetryAfterMs(
  header: string | null,
  now = Date.now(),
): number | null {
  if (!header?.trim()) return null;
  const raw = header.trim();
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.min(seconds, 3600) * 1000;
  }
  const when = Date.parse(raw);
  if (Number.isNaN(when)) return null;
  return Math.max(0, Math.min(when - now, 3600_000));
}

export function notionConfigured(): boolean {
  return Boolean(process.env.NOTION_TOKEN?.trim() && notionDatabaseId());
}

export function createNotionRestClient(
  token = process.env.NOTION_TOKEN || "",
): NotionClient {
  if (!token.trim()) {
    throw new Error("缺少 NOTION_TOKEN：无法创建 Notion REST 客户端");
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    "Notion-Version": "2022-06-28",
    "Content-Type": "application/json",
  };

  async function request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const res = await fetch(`https://api.notion.com/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const msg =
        (json as { message?: string }).message ||
        JSON.stringify(json).slice(0, 400);
      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      throw new NotionHttpError(res.status, msg, retryAfterMs);
    }
    return json;
  }

  return {
    async createPage({ databaseId, properties }) {
      const page = await request("POST", "/pages", {
        parent: { database_id: databaseId },
        properties,
      });
      return {
        id: String(page.id),
        url: page.url ? String(page.url) : undefined,
        properties: page.properties as Record<string, unknown> | undefined,
      };
    },

    async updatePage({ pageId, properties }) {
      const page = await request("PATCH", `/pages/${encodeURIComponent(pageId)}`, { properties });
      return {
        id: String(page.id),
        url: page.url ? String(page.url) : undefined,
        properties: page.properties as Record<string, unknown> | undefined,
      };
    },

    async findPageByOrderNo({ databaseId, orderNo, platform }) {
      const result = await request("POST", `/databases/${encodeURIComponent(databaseId)}/query`, {
        page_size: platform ? 20 : 2,
        filter: { property: "订单号", rich_text: { equals: orderNo } },
      });
      // 平台在这里比，不交给 Notion：那边可能还是旧写法，按字面比会找不到，再建一页就重复了
      const results = ((result.results as NotionPageRef[]) || []).filter((p) => !platform || platformKey(plainText(p.properties?.["购物平台"])) === platformKey(platform));
      if (results.length === 1) return results[0]!;
      return null;
    },
  };
}

function plainText(prop: unknown): string {
  const parts = (prop as { rich_text?: { plain_text?: string; text?: { content?: string } }[] } | undefined)?.rich_text ?? [];
  return parts.map((t) => t.plain_text ?? t.text?.content ?? "").join("");
}

/** In-memory Notion client for unit tests. */
export function createMemoryNotionClient(): NotionClient & {
  pages: Map<string, { properties: Record<string, unknown>; url: string }>;
  failNext?: number;
  failMessage?: string;
} {
  const pages = new Map<
    string,
    { properties: Record<string, unknown>; url: string }
  >();
  let seq = 0;
  const client = {
    pages,
    failNext: 0,
    failMessage: "simulated notion failure",
    async createPage({ properties }: Parameters<NotionClient["createPage"]>[0]) {
      if (client.failNext > 0) {
        client.failNext -= 1;
        throw new Error(client.failMessage);
      }
      seq += 1;
      const id = `mem-page-${seq}`;
      const url = `https://notion.test/${id}`;
      pages.set(id, { properties, url });
      return { id, url, properties };
    },
    async updatePage({ pageId, properties }: Parameters<NotionClient["updatePage"]>[0]) {
      if (client.failNext > 0) {
        client.failNext -= 1;
        throw new Error(client.failMessage);
      }
      const existing = pages.get(pageId);
      if (!existing) throw new Error(`page not found: ${pageId}`);
      existing.properties = { ...existing.properties, ...properties };
      return { id: pageId, url: existing.url, properties: existing.properties };
    },
    async findPageByOrderNo({
      orderNo,
      platform,
    }: Parameters<NotionClient["findPageByOrderNo"]>[0]) {
      const needle = String(orderNo || "").trim();
      if (!needle) return null;
      for (const [id, page] of pages.entries()) {
        const props = page.properties || {};
        const orderProp = props["订单号"] as
          | { rich_text?: { text?: { content?: string } }[] }
          | undefined;
        const platformProp = props["购物平台"] as
          | { rich_text?: { text?: { content?: string } }[] }
          | undefined;
        const gotOrder = (orderProp?.rich_text || [])
          .map((t) => t.text?.content || "")
          .join("");
        const gotPlatform = (platformProp?.rich_text || [])
          .map((t) => t.text?.content || "")
          .join("");
        if (gotOrder !== needle) continue;
        if (platform && gotPlatform && platformKey(gotPlatform) !== platformKey(platform)) continue;
        return { id, url: page.url, properties: page.properties };
      }
      return null;
    },
  };
  return client;
}
