/**
 * 设置页存储（data/app-settings.json）：自动查件、向导状态。邮箱只认 .env
 * （v1.5.0 起页面不再保存邮箱和授权码，旧版本保存的启动时删除）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  effectiveMailConfig,
  effectiveTrackPollMinutes,
  readAppSettings,
  dropPageMailSettings,
  saveMailAuto,
  saveTrackPollMinutes,
  setSetupDone,
} from "../../server/services/appSettings.ts";
import { mailPublicStatus } from "../../server/services/mailIngest/config.ts";
import { explainMailError, testMailLogin } from "../../server/services/mailIngest/imapSync.ts";

const CODE = "AUTHCODE-x9k2m7";

describe("app settings", () => {
  let dir = "";
  let file = "";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wuliu-app-settings-"));
    file = join(dir, "app-settings.json");
    vi.stubEnv("APP_SETTINGS_PATH", file);
    for (const k of ["MAIL_PROVIDER", "MAIL_USER", "MAIL_AUTH_CODE", "MAIL_IMAP_HOST", "MAIL_IMAP_PORT", "TRACK_POLL_MINUTES"]) {
      vi.stubEnv(k, "");
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts empty, and a damaged file counts as empty", () => {
    expect(readAppSettings()).toMatchObject({ trackPollMinutes: null, setupDone: false });
    expect(mailPublicStatus().configured).toBe(false);
    writeFileSync(file, "{not json");
    expect(readAppSettings().setupDone).toBe(false);
  });

  it("mail comes from .env only", () => {
    expect(effectiveMailConfig()).toMatchObject({ provider: null, authCode: null, source: null });
    vi.stubEnv("MAIL_PROVIDER", "qq");
    vi.stubEnv("MAIL_USER", "env@qq.com");
    vi.stubEnv("MAIL_AUTH_CODE", "ENVCODE");
    expect(effectiveMailConfig()).toMatchObject({ user: "env@qq.com", authCode: "ENVCODE", source: "env", host: "imap.qq.com", port: 993 });
    const status = mailPublicStatus();
    expect(status).toMatchObject({ configured: true, source: "env", userMasked: "***@qq.com" });
    expect(JSON.stringify(status)).not.toContain("ENVCODE");
    vi.stubEnv("MAIL_PROVIDER", "custom");
    vi.stubEnv("MAIL_IMAP_HOST", "imap.example.com");
    vi.stubEnv("MAIL_IMAP_PORT", "1993");
    expect(effectiveMailConfig()).toMatchObject({ host: "imap.example.com", port: 1993 });
  });

  it("a mailbox saved on the page by an older version is ignored, then removed; other settings stay", () => {
    writeFileSync(
      file,
      JSON.stringify({ mail: { provider: "qq", user: "me@qq.com", authCode: CODE }, trackPollMinutes: 30, setupDone: true }),
    );
    expect(effectiveMailConfig().authCode).toBeNull();
    expect(mailPublicStatus().configured).toBe(false);
    expect(dropPageMailSettings()).toBe(true);
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain(CODE);
    expect(text).not.toContain("me@qq.com");
    expect(readAppSettings()).toMatchObject({ trackPollMinutes: 30, setupDone: true });
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    // Nothing left to remove; no file at all is fine too.
    expect(dropPageMailSettings()).toBe(false);
    rmSync(file);
    expect(dropPageMailSettings()).toBe(false);
  });

  it("saving any other setting never writes a mail block back", () => {
    writeFileSync(file, JSON.stringify({ mail: { authCode: CODE } }));
    saveTrackPollMinutes(15);
    expect(readFileSync(file, "utf8")).not.toContain(CODE);
  });

  it("track poll: settings first, then TRACK_POLL_MINUTES, 0 = off", () => {
    expect(effectiveTrackPollMinutes()).toEqual({ minutes: 0, source: null });
    vi.stubEnv("TRACK_POLL_MINUTES", "60");
    expect(effectiveTrackPollMinutes()).toEqual({ minutes: 60, source: "env" });
    saveTrackPollMinutes(0);
    expect(effectiveTrackPollMinutes()).toEqual({ minutes: 0, source: "settings" });
    saveTrackPollMinutes(null);
    expect(effectiveTrackPollMinutes().minutes).toBe(60);
  });

  it("setup flag", () => {
    setSetupDone(true);
    expect(readAppSettings().setupDone).toBe(true);
    setSetupDone(false);
    expect(readAppSettings().setupDone).toBe(false);
  });

  it("v2.38.0 mail auto: on by default, off when saved, other settings stay", () => {
    expect(readAppSettings().mailAuto).toBe(true);
    saveTrackPollMinutes(30);
    saveMailAuto(false);
    expect(readAppSettings()).toMatchObject({ mailAuto: false, trackPollMinutes: 30 });
    setSetupDone(true);
    expect(readAppSettings().mailAuto).toBe(false);
    saveMailAuto(true);
    expect(readAppSettings().mailAuto).toBe(true);
    // only an explicit false turns it off
    writeFileSync(file, JSON.stringify({ mailAuto: "no" }));
    expect(readAppSettings().mailAuto).toBe(true);
  });
});

describe("mail login errors", () => {
  it("explains auth failures without echoing the code", () => {
    const msg = explainMailError(
      { authenticationFailed: true, responseText: `LOGIN failed for ${CODE}` },
      CODE,
    );
    expect(msg).toContain("授权码");
    expect(msg).not.toContain(CODE);
  });

  it("explains unknown hosts and timeouts", () => {
    expect(explainMailError({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND imap.nowhere" })).toContain("找不到邮件服务器");
    expect(explainMailError({ code: "ETIMEDOUT", message: "connect ETIMEDOUT" })).toContain("连不上");
  });

  it("a closed port fails fast and never throws", async () => {
    const r = await testMailLogin({ user: "me@qq.com", authCode: CODE, host: "127.0.0.1", port: 1, timeoutMs: 3000 });
    expect(r.ok).toBe(false);
    expect(r.message).not.toContain(CODE);
    expect(r.message.length).toBeGreaterThan(0);
  });
});
