/**
 * v2.7.0 同步到 Google 日历：用一个内存里的假 Google（授权 + 日历 API），不联网。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { call, fakeGoogle } from "./googleFake.ts";
import { authorizeBoardRequest } from "../../server/auth.ts";
import { setGoogleFetchForTests } from "../../server/services/google/googleApi.ts";
import { googleFilePath, readGoogleFile } from "../../server/services/google/googleStore.ts";
import { completeTask, createTask, listTasks } from "../../server/services/tasks.ts";

describe("Google 日历同步", () => {
  let db: AppDb;
  let client: PGlite;
  const { g, handler } = fakeGoogle();
  const events = () => [...[...g.calendars.values()].at(-1)!.events.values()];

  let dir = "";
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "gcal-"));
    vi.stubEnv("APP_SETTINGS_PATH", join(dir, "app-settings.json"));
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
    vi.stubEnv("GOOGLE_TOKEN_URL", "https://fake.google/token");
    vi.stubEnv("GOOGLE_REVOKE_URL", "https://fake.google/revoke");
    vi.stubEnv("GOOGLE_API_BASE", "https://fake.google");
    vi.stubEnv("API_PORT", "43999");
    vi.stubEnv("GOOGLE_WRITE_GAP_MS", "0");
    setGoogleFetchForTests(handler as typeof fetch);
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    setGoogleFetchForTests(null);
    vi.unstubAllEnvs();
    await client.close();
  });

  let taskId = "";

  it("saves the app credentials write-only and refuses bad ones", async () => {
    expect((await call(db, "GET", "/api/google/status")).json.google).toMatchObject({ configured: false, connected: false });
    expect((await call(db, "PUT", "/api/google/client", { clientId: "abc", clientSecret: "secret-123456" })).status).toBe(400);
    const r = await call(db, "PUT", "/api/google/client", {
      clientId: "1234567890-abc.apps.googleusercontent.com",
      clientSecret: "GOCSPX-test-secret",
    });
    expect(r.status).toBe(200);
    expect(r.json.google).toMatchObject({ configured: true, clientSource: "page", redirectUri: "http://127.0.0.1:43999/api/google/callback" });
    expect(JSON.stringify(r.json)).not.toContain("GOCSPX");
    if (process.platform !== "win32") expect(statSync(googleFilePath()).mode & 0o077).toBe(0);
  });

  it("connects through the Google page and back (PKCE, one-time state); the callback needs no board login", async () => {
    const { json } = await call(db, "POST", "/api/google/connect");
    const auth = new URL(json.url);
    expect(auth.searchParams.get("client_id")).toBe("1234567890-abc.apps.googleusercontent.com");
    expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
    expect(auth.searchParams.get("scope")).toContain("calendar.app.created");
    const state = auth.searchParams.get("state")!;

    expect((await call(db, "GET", `/api/google/callback?code=c1&state=forged`)).status).toBe(400);
    const ok = await call(db, "GET", `/api/google/callback?code=c1&state=${state}`);
    expect(ok.status).toBe(200);
    expect(ok.text).toContain("已连接 Google 账号");
    // the state is single-use
    expect((await call(db, "GET", `/api/google/callback?code=c1&state=${state}`)).status).toBe(400);

    vi.stubEnv("BOARD_API_TOKEN", "a-long-board-password");
    const fakeReq = { headers: {} } as IncomingMessage;
    expect(authorizeBoardRequest(fakeReq, "/api/google/callback").ok).toBe(true);
    expect(authorizeBoardRequest(fakeReq, "/api/google/status").ok).toBe(false);
    vi.stubEnv("BOARD_API_TOKEN", "");

    const st = (await call(db, "GET", "/api/google/status")).json.google;
    expect(st).toMatchObject({ connected: true, email: "ops@example.com", expired: false });
    // v2.66.5 the token is on disk only encrypted; the server can still use it
    expect(readFileSync(googleFilePath(), "utf8")).not.toContain("rt-1");
    expect(readGoogleFile().tokens?.refreshToken).toBe("rt-1");
    expect(JSON.stringify(st)).not.toContain("rt-1");
  });

  it("v2.66.5: a google.json saved in plain text by an older version keeps working and is rewritten encrypted", () => {
    const before = readFileSync(googleFilePath(), "utf8");
    try {
      const f = readGoogleFile();
      writeFileSync(googleFilePath(), JSON.stringify({ ...f, client: { clientId: "cid-old", clientSecret: "OLD-CLIENT-SECRET" }, tokens: { refreshToken: "OLD-RT", accessToken: "OLD-AT", expiresAt: 1 } }));
      const read = readGoogleFile();
      expect(read.client).toEqual({ clientId: "cid-old", clientSecret: "OLD-CLIENT-SECRET" });
      expect(read.tokens).toMatchObject({ refreshToken: "OLD-RT", accessToken: "OLD-AT" });
      const disk = readFileSync(googleFilePath(), "utf8");
      for (const secret of ["OLD-CLIENT-SECRET", "OLD-RT", "OLD-AT"]) expect(disk).not.toContain(secret);
      expect(disk).toContain("cid-old");
    } finally {
      writeFileSync(googleFilePath(), before);
    }
  });

  it("creates the 物流进度 calendar and one event per item; a second sync sends nothing", async () => {
    const due = new Date(Date.now() + 2 * 86_400_000);
    due.setUTCHours(2, 30, 0, 0); // 10:30 上海
    const t = await createTask(db, { type: "manual", title: "联系转运商确认清关", dueAt: due.toISOString() });
    taskId = t.ok ? t.task!.id : "";
    await createTask(db, { type: "manual", title: "核对运费", dueAt: null });
    await call(db, "POST", "/api/orders", { platform: "Acme", orderNo: "A-1", amount: "18", currency: "USD", orderedAt: new Date().toISOString().slice(0, 10) });

    const r = await call(db, "POST", "/api/google/calendar/sync");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, deleted: 0, pending: 0 });
    // two tasks, plus 需跟进 for the order that has no tracking number yet
    expect(r.json.created).toBe(events().length);
    expect(events().map((e) => e.extendedProperties.private.wuliuKind).sort()).toEqual(["follow", "task", "task"]);
    expect([...g.calendars.values()][0]!.summary).toBe("物流进度");
    const ev = events().find((e) => e.summary.includes("联系转运商"))!;
    expect(ev.id).toMatch(/^wl[0-9a-f]{40}$/);
    expect(ev.start.dateTime).toMatch(/T10:30:00\+08:00$/);
    // 费用 is off by default
    expect(events().some((e) => e.extendedProperties.private.wuliuKind === "fee")).toBe(false);

    const again = await call(db, "POST", "/api/google/calendar/sync");
    expect(again.json).toMatchObject({ created: 0, updated: 0, deleted: 0 });
    expect((await call(db, "GET", "/api/google/status")).json.google.lastSyncAt).toBeTruthy();
  });

  it("follows the chosen kinds and removes events whose item is gone", async () => {
    const r = await call(db, "PUT", "/api/google/calendar", { kinds: ["task", "fee"] });
    expect(r.json.google.calendar.kinds).toEqual(["task", "fee"]);
    expect((await call(db, "PUT", "/api/google/calendar", { kinds: ["bogus"] })).status).toBe(400);
    const s = await call(db, "POST", "/api/google/calendar/sync");
    expect(s.json.created).toBe(1);
    expect(events().some((e) => e.extendedProperties.private.wuliuKind === "fee")).toBe(true);

    const other = (await listTasks(db, { status: "open" })).find((x) => x.title === "核对运费")!;
    await completeTask(db, other.id);
    const d = await call(db, "POST", "/api/google/calendar/sync");
    expect(d.json.deleted).toBe(1);
    expect(events().some((e) => e.summary.includes("核对运费"))).toBe(false);
  });

  it("two-way: a task moved in Google changes its due time; one deleted in Google is not recreated", async () => {
    await call(db, "PUT", "/api/google/calendar", { direction: "two_way" });
    await call(db, "POST", "/api/google/calendar/sync");
    const cal = [...g.calendars.values()].at(-1)!;
    const ev = events().find((e) => e.extendedProperties.private.wuliuTaskId === taskId)!;
    const moved = new Date(Date.now() + 5 * 86_400_000);
    const day = new Date(moved.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
    cal.events.set(ev.id, { ...ev, start: { dateTime: `${day}T15:00:00+08:00` }, updated: new Date(Date.now() + 1000).toISOString() });

    const r = await call(db, "POST", "/api/google/calendar/sync");
    expect(r.json.pulled).toBe(1);
    const task = (await listTasks(db, { status: "open" })).find((x) => x.id === taskId)!;
    expect(task.dueAt!.toISOString()).toBe(new Date(`${day}T15:00:00+08:00`).toISOString());
    expect(cal.events.get(ev.id).start.dateTime).toBe(`${day}T15:00:00+08:00`);

    cal.events.set(ev.id, { ...cal.events.get(ev.id), status: "cancelled", updated: new Date(Date.now() + 2000).toISOString() });
    await call(db, "POST", "/api/google/calendar/sync");
    await call(db, "POST", "/api/google/calendar/sync");
    expect(cal.events.get(ev.id).status).toBe("cancelled");
  });

  it("stops when Google says 'too fast' and carries on next time", async () => {
    await call(db, "PUT", "/api/google/calendar", { kinds: ["task", "fee", "follow"], direction: "push" });
    // saving starts a sync in the background: let it finish, then start from a settled state
    await call(db, "POST", "/api/google/calendar/sync");
    expect((await call(db, "POST", "/api/google/calendar/sync")).json).toMatchObject({ created: 0, pending: 0 });
    for (let i = 0; i < 4; i++) await createTask(db, { type: "manual", title: `批量待办 ${i}`, dueAt: null });
    g.throttleAfter = 2;
    try {
      const r = await call(db, "POST", "/api/google/calendar/sync");
      expect(r.json).toMatchObject({ ok: true, created: 2, pending: 2 });
    } finally {
      g.throttleAfter = -1;
    }
    const r2 = await call(db, "POST", "/api/google/calendar/sync");
    expect(r2.json).toMatchObject({ ok: true, created: 2, pending: 0 });
  });

  it("recreates the calendar if it was deleted in Google", async () => {
    g.calendars.clear();
    const r = await call(db, "POST", "/api/google/calendar/sync");
    expect(r.json.ok).toBe(true);
    expect(g.calendars.size).toBe(1);
    expect(events().length).toBeGreaterThan(0);
  });

  it("an expired grant pauses syncing until reconnected", async () => {
    const f = JSON.parse(readFileSync(googleFilePath(), "utf8"));
    f.tokens.expiresAt = 0;
    writeFileSync(googleFilePath(), JSON.stringify(f));
    g.refreshFails = true;
    const r = await call(db, "POST", "/api/google/calendar/sync");
    expect(r.status).toBe(502);
    expect(r.json.google).toMatchObject({ expired: true, lastError: expect.stringContaining("过期") });
    const calls = g.tokenCalls;
    await call(db, "POST", "/api/google/calendar/sync");
    expect(g.tokenCalls).toBe(calls);
    g.refreshFails = false;
  });

  it("disconnect forgets the tokens and revokes them", async () => {
    const r = await call(db, "POST", "/api/google/disconnect");
    expect(r.json.google).toMatchObject({ connected: false, email: null, expired: false });
    expect(g.revoked).toEqual(["rt-1"]);
    expect(readFileSync(googleFilePath(), "utf8")).not.toContain("rt-1");
    expect((await call(db, "POST", "/api/google/calendar/sync")).json.ok).toBe(false);
  });
});

describe("which calendar items go to Google", () => {
  it("only a delivered parcel's latest tracking update, not every update", async () => {
    const { syncable, eventBodyFor, eventIdFor } = await import("../../server/services/google/calendarSync.ts");
    const base = { kind: "eta" as const, day: "2026-12-10", time: "09:15", title: "x", cell: "x", minute: 555 };
    expect(syncable({ ...base, key: "ev:p1", tag: "物流" })).toBe(false);
    expect(syncable({ ...base, key: "ev:p1", tag: "已签收" })).toBe(true);
    expect(syncable({ ...base, key: "eta:p1", tag: "预计送达", minute: -1 })).toBe(true);
    expect(eventIdFor("task:1")).toBe(eventIdFor("task:1"));
    expect(eventIdFor("task:1")).not.toBe(eventIdFor("task:2"));
    const allDay = eventBodyFor({ ...base, key: "eta:p1", tag: "预计送达", title: "预计送达 · 现在：运输中", time: "预计全天", minute: -1, day: "2026-12-31" });
    expect(allDay.start).toEqual({ date: "2026-12-31" });
    expect(allDay.end).toEqual({ date: "2027-01-01" });
    expect(allDay.summary).toBe("预计送达 · 现在：运输中");
    const timed = eventBodyFor({ ...base, key: "task:1", kind: "task", tag: "待办", title: "联系转运商", taskId: "1" } as never);
    expect(timed.start).toEqual({ dateTime: "2026-12-10T09:15:00+08:00", timeZone: "Asia/Shanghai" });
    expect(timed.end.dateTime).toBe("2026-12-10T01:45:00.000Z");
    expect(timed.summary).toBe("待办 · 联系转运商");
  });
});
