/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * v2.8.0 日历 · 事项关联文档：待办关联 Google 云端硬盘文件 / 链接，搜索云端硬盘，
 * 同步到 Google 日历时作为日程附件。假 Google，不联网。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { call, fakeGoogle } from "./googleFake.ts";
import { setGoogleFetchForTests } from "../../server/services/google/googleApi.ts";
import { parseDriveUrl } from "../../server/services/taskLinks.ts";
import { createTask } from "../../server/services/tasks.ts";
import { exportLedgerBackup } from "../../server/services/ledgerBackup.ts";

const DOC = "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit";
const SHEET = "https://docs.google.com/spreadsheets/d/1ZyXwVuTsRqPoNmLkJiHgFeDcBa98765/edit#gid=0";

describe("parseDriveUrl", () => {
  it("knows Docs / Sheets / Slides / Drive links and nothing else", () => {
    expect(parseDriveUrl(DOC)).toEqual({ fileId: "1AbCdEfGhIjKlMnOpQrStUvWxYz012345", mimeType: "application/vnd.google-apps.document" });
    expect(parseDriveUrl(SHEET)?.mimeType).toBe("application/vnd.google-apps.spreadsheet");
    expect(parseDriveUrl("https://docs.google.com/presentation/u/1/d/1PresentationId0001/edit")?.fileId).toBe("1PresentationId0001");
    expect(parseDriveUrl("https://drive.google.com/file/d/1FileIdFileId01/view")).toEqual({ fileId: "1FileIdFileId01", mimeType: null });
    expect(parseDriveUrl("https://drive.google.com/open?id=1OpenIdOpenId01")?.fileId).toBe("1OpenIdOpenId01");
    expect(parseDriveUrl("https://example.com/document/d/1AbCdEfGhIjKlMnOp")).toBeNull();
    expect(parseDriveUrl("not a url")).toBeNull();
  });
});

describe("待办关联文档", () => {
  let db: AppDb;
  let client: PGlite;
  const { g, handler } = fakeGoogle();
  let taskId = "";

  let dir = "";
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "links-"));
    vi.stubEnv("APP_SETTINGS_PATH", join(dir, "app-settings.json"));
    vi.stubEnv("GOOGLE_CLIENT_ID", "1234567890-abc.apps.googleusercontent.com");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "GOCSPX-test-secret");
    vi.stubEnv("GOOGLE_TOKEN_URL", "https://fake.google/token");
    vi.stubEnv("GOOGLE_API_BASE", "https://fake.google");
    vi.stubEnv("GOOGLE_WRITE_GAP_MS", "0");
    setGoogleFetchForTests(handler as typeof fetch);
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    const t = await createTask(db, { type: "manual", title: "联系转运商，确认清关进度", dueAt: new Date(Date.now() + 86_400_000).toISOString() });
    taskId = t.ok ? t.task!.id : "";
    g.driveFiles.push(
      { id: "1AbCdEfGhIjKlMnOpQrStUvWxYz012345", name: "6083 清关资料汇总", mimeType: "application/vnd.google-apps.document", modifiedTime: "2026-12-10T02:00:00Z", webViewLink: DOC },
      { id: "1SheetSheetSheet01", name: "12 月转运对账表", mimeType: "application/vnd.google-apps.spreadsheet", modifiedTime: "2026-12-09T02:00:00Z", webViewLink: "https://docs.google.com/spreadsheets/d/1SheetSheetSheet01/edit" },
      { id: "1PdfPdfPdfPdf0001", name: "Q4 'SOP' 清关发票.pdf", mimeType: "application/pdf", modifiedTime: "2026-12-08T02:00:00Z", webViewLink: "https://drive.google.com/file/d/1PdfPdfPdfPdf0001/view" },
    );
  });
  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    setGoogleFetchForTests(null);
    vi.unstubAllEnvs();
    await client.close();
  });

  it("links pasted URLs without Google: a known Docs link gets a type name, others the site name", async () => {
    const r = await call(db, "POST", `/api/tasks/${taskId}/links`, { urls: [DOC, "https://example.com/rates?x=1"] });
    expect(r.status).toBe(200);
    expect(r.json.links.map((l: any) => [l.title, l.fileId])).toEqual([
      ["Google 文档", "1AbCdEfGhIjKlMnOpQrStUvWxYz012345"],
      ["example.com", null],
    ]);
    // the same file again is not linked twice
    expect((await call(db, "POST", `/api/tasks/${taskId}/links`, { urls: [DOC] })).json.links).toHaveLength(2);
    expect((await call(db, "POST", `/api/tasks/${taskId}/links`, { urls: ["http://plain.example.com"] })).status).toBe(400);
    expect((await call(db, "POST", `/api/tasks/${taskId}/links`, { urls: ["javascript:alert(1)"] })).status).toBe(400);
    expect((await call(db, "POST", "/api/tasks/not-a-uuid/links", { urls: [DOC] })).status).toBe(404);
    expect((await call(db, "POST", "/api/tasks/00000000-0000-4000-8000-000000000000/links", { urls: [DOC] })).status).toBe(404);
  });

  it("searching Drive needs the extra permission; connecting can ask for it", async () => {
    expect((await call(db, "GET", "/api/google/drive/search?q=清关")).status).toBe(403);
    const c = await call(db, "POST", "/api/google/connect", { scopes: ["drive"] });
    const auth = new URL(c.json.url);
    expect(auth.searchParams.get("scope")).toContain("drive.metadata.readonly");
    g.grantScope = `openid email https://www.googleapis.com/auth/calendar.app.created https://www.googleapis.com/auth/drive.metadata.readonly`;
    await call(db, "GET", `/api/google/callback?code=c&state=${auth.searchParams.get("state")}`);
    expect((await call(db, "GET", "/api/google/status")).json.google.driveAccess).toBe(true);
  });

  it("searches Drive by name (quotes escaped) and links picked files", async () => {
    const r = await call(db, "GET", "/api/google/drive/search?q=" + encodeURIComponent("'SOP'"));
    expect(r.status).toBe(200);
    expect(r.json.files.map((f: any) => f.name)).toEqual(["Q4 'SOP' 清关发票.pdf"]);
    expect(g.driveQueries.at(-1)).toContain("name contains '\\'SOP\\''");
    expect(g.driveQueries.at(-1)).toContain("trashed = false");

    const pick = await call(db, "POST", `/api/tasks/${taskId}/links`, { files: [g.driveFiles[1], g.driveFiles[2]] });
    expect(pick.json.links.map((l: any) => l.title)).toEqual(["Google 文档", "example.com", "12 月转运对账表", "Q4 'SOP' 清关发票.pdf"]);
    // with the permission, a pasted link reads the real file name
    const t2 = await createTask(db, { type: "manual", title: "核对运费", dueAt: null });
    const named = await call(db, "POST", `/api/tasks/${t2.ok ? t2.task!.id : ""}/links`, { urls: [DOC] });
    expect(named.json.links[0].title).toBe("6083 清关资料汇总");

    const all = await call(db, "GET", `/api/task-links?taskIds=${taskId},junk`);
    expect(all.json.links).toHaveLength(4);
  });

  it("sends Drive files as event attachments and other links in the description", async () => {
    const r = await call(db, "POST", "/api/google/calendar/sync");
    expect(r.json.ok).toBe(true);
    const cal = [...g.calendars.values()].at(-1)!;
    const ev = [...cal.events.values()].find((e) => e.extendedProperties.private.wuliuTaskId === taskId)!;
    expect(ev.attachments.map((a: any) => a.title)).toEqual(["Google 文档", "12 月转运对账表", "Q4 'SOP' 清关发票.pdf"]);
    expect(ev.description).toContain("相关链接：example.com https://example.com/rates?x=1");
    expect(g.eventQueries.some((q) => q.includes("supportsAttachments=true"))).toBe(true);
  });

  it("unlinking updates the event; links are in the JSON backup", async () => {
    const links = (await call(db, "GET", `/api/task-links?taskIds=${taskId}`)).json.links;
    const gone = links.find((l: any) => l.title === "Q4 'SOP' 清关发票.pdf");
    expect((await call(db, "DELETE", `/api/task-links/${gone.id}`)).status).toBe(200);
    expect((await call(db, "DELETE", `/api/task-links/${gone.id}`)).status).toBe(404);
    const r = await call(db, "POST", "/api/google/calendar/sync");
    expect(r.json.updated).toBe(1);
    const ev = [...[...g.calendars.values()].at(-1)!.events.values()].find((e) => e.extendedProperties.private.wuliuTaskId === taskId)!;
    expect(ev.attachments).toHaveLength(2);
    const backup = await exportLedgerBackup(db);
    expect(backup.taskLinks).toHaveLength(4);
  });
});
