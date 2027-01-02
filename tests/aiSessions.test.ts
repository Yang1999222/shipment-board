/** v2.66.0 AI 助手会话（抽屉和 AI 助手页共用）：存取、搬旧对话、标题、改名、删除、分组、引用。 */
import { beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage, ChatRef } from "../src/lib/aiChat.ts";
import {
  CURRENT_KEY,
  SESSIONS_KEY,
  SESSIONS_MAX,
  dropCache,
  groupChatSessions,
  loadSessions,
  readCurrentId,
  removeSession,
  renameSession,
  sessionRefs,
  sessionSummary,
  updateSession,
  writeCurrentId,
  type ChatSession,
} from "../src/lib/aiSessions.ts";

const mem = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
};
for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(globalThis, name, { configurable: true, value: mem() });
Object.defineProperty(globalThis, "window", { configurable: true, value: { dispatchEvent: () => true } });

const user = (content: string, at = "2026-12-18T02:00:00.000Z"): ChatMessage => ({ id: `u-${content}`, role: "user", content, at });
const ref = (packageId: string, trackingNo: string): ChatRef => ({ packageId, trackingNo, label: "Acme 手环", stage: "运输中" });
const answer = (content: string, refs: ChatRef[] = [], sources: string[] = [], at = "2026-12-18T02:01:00.000Z"): ChatMessage => ({
  id: `a-${content}`,
  role: "assistant",
  content,
  at,
  model: "deepseek:deepseek-chat",
  fallbackFrom: null,
  refs,
  actions: [],
  actionState: {},
  tools: [],
  sources,
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  dropCache();
});

describe("AI 助手会话", () => {
  it("moves the drawer's old tab-only chats in once, keeping the current one current", () => {
    sessionStorage.setItem(
      "wuliu-ai-chat-history",
      JSON.stringify([{ id: "old1", title: "哪些停更了", at: "2026-12-16T02:00:00.000Z", count: 1, messages: [user("哪些停更了", "2026-12-16T02:00:00.000Z")], context: null }]),
    );
    sessionStorage.setItem("wuliu-ai-chat", JSON.stringify({ id: "cur", messages: [user("本月花了多少")], context: { packageId: "p1", trackingNo: "1234567890" }, model: "ollama:qwen" }));
    const list = loadSessions();
    expect(list.map((s) => s.id)).toEqual(["cur", "old1"]);
    expect(list[0]).toMatchObject({ title: "本月花了多少", model: "ollama:qwen", context: { trackingNo: "1234567890" } });
    expect(readCurrentId()).toBe("cur");
    // 第二次不再搬（新存储已经有了）
    sessionStorage.setItem("wuliu-ai-chat-history", JSON.stringify([{ id: "old2", messages: [user("x")] }]));
    dropCache();
    expect(loadSessions().map((s) => s.id)).toEqual(["cur", "old1"]);
  });

  it("titles follow the first question until renamed; empty sessions are not kept except the current one", () => {
    writeCurrentId("a");
    updateSession("a", (s) => ({ ...s, messages: [user("哪些包裹\n超过 3 天没更新？")] }));
    expect(loadSessions()[0]).toMatchObject({ id: "a", title: "哪些包裹 超过 3 天没更新？" });
    renameSession("a", "  停更排查  ");
    updateSession("a", (s) => ({ ...s, messages: [...s.messages, answer("有 **2** 票：`1234567890` …")] }));
    expect(loadSessions()[0]).toMatchObject({ title: "停更排查", renamed: true, at: "2026-12-18T02:01:00.000Z" });
    expect(sessionSummary(loadSessions()[0]!)).toBe("有 2 票：1234567890 …");
    renameSession("a", "");
    expect(loadSessions()[0]!.title).toBe("哪些包裹 超过 3 天没更新？");

    writeCurrentId("b");
    updateSession("b", (s) => ({ ...s, model: "ollama:qwen" }));
    expect(loadSessions().map((s) => s.id).sort()).toEqual(["a", "b"]);
    writeCurrentId("a");
    updateSession("a", (s) => s);
    expect(loadSessions().map((s) => s.id)).toEqual(["a"]);
  });

  it("keeps at most 30, newest first, and deleting the current one clears it", () => {
    for (let i = 0; i < SESSIONS_MAX + 3; i++) {
      const at = new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString();
      updateSession(`s${i}`, (s) => ({ ...s, messages: [user(`q${i}`, at)] }));
    }
    const list = loadSessions();
    expect(list).toHaveLength(SESSIONS_MAX);
    expect(list[0]!.id).toBe(`s${SESSIONS_MAX + 2}`);
    writeCurrentId(list[0]!.id);
    removeSession(list[0]!.id);
    expect(readCurrentId()).toBeNull();
    expect(loadSessions().map((s) => s.id)).not.toContain(list[0]!.id);
    expect(JSON.parse(localStorage.getItem(SESSIONS_KEY)!)).toHaveLength(SESSIONS_MAX - 1);
    expect(localStorage.getItem(CURRENT_KEY)).toBeNull();
  });

  it("groups by today / yesterday / this week / earlier and searches titles and messages", () => {
    const now = Date.parse("2026-12-18T10:00:00+08:00"); // 周五
    const at = (d: number, h = 9) => new Date(Date.UTC(2026, 11, d, h - 8)).toISOString();
    const s = (id: string, q: string, when: string, extra: ChatMessage[] = []): ChatSession => ({ id, title: q, at: when, messages: [user(q, when), ...extra], context: null, model: null });
    const list = [s("t", "今天的", at(18, 8)), s("y", "昨天的", at(17)), s("w", "周一的", at(14)), s("e", "上周的", at(12)), s("n", "空的", at(18))];
    list[4]!.messages = [];
    expect(groupChatSessions(list, "", now).map((g) => `${g.label}:${g.items.map((x) => x.id).join(",")}`)).toEqual(["今天:t", "昨天:y", "本周:w", "更早:e"]);
    const withAnswer = [s("x", "停更", at(18), [answer("DEMO-INT-6083 停了 96 小时")])];
    expect(groupChatSessions(withAnswer, "demo-int", now)[0]!.items.map((x) => x.id)).toEqual(["x"]);
    expect(groupChatSessions(withAnswer, "账单", now)).toEqual([]);
  });

  it("lists the shipments and sources a session referred to, latest first, once each", () => {
    const sess: ChatSession = {
      id: "r",
      title: "x",
      at: "",
      context: null,
      model: null,
      messages: [user("a"), answer("1", [ref("p1", "1234567890")], ["轨迹"]), user("b"), answer("2", [ref("p2", "1Z999AA10123456784"), ref("p1", "1234567890")], ["轨迹", "待办"])],
    };
    const r = sessionRefs(sess);
    expect(r.refs.map((x) => x.packageId)).toEqual(["p2", "p1"]);
    expect(r.sources.sort()).toEqual(["待办", "轨迹"]);
    expect(sessionRefs(null)).toEqual({ refs: [], sources: [] });
  });
});
