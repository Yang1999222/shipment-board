/** 日志文件: tee into a day file, mask secrets, prune old days, cap size. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  listLogFiles,
  localDay,
  logDir,
  pruneLogs,
  redact,
  startLogFile,
  stopLogFileForTests,
} from "../../server/logFile.ts";

const dirs: string[] = [];
function tmp() {
  const d = mkdtempSync(join(tmpdir(), "wuliu-log-"));
  dirs.push(d);
  return d;
}

afterEach(() => {
  stopLogFileForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("redact", () => {
  it("masks token / password / key values, keeps the rest", () => {
    expect(redact("GET /x?token=abc123&page=2")).toBe("GET /x?token=***&page=2");
    expect(redact('{"authCode":"q8w3e1x","user":"a@b.c"}')).toBe('{"authCode":"***","user":"a@b.c"}');
    expect(redact("password: hunter22 ok")).toBe("password: *** ok");
    expect(redact("API_KEY=sk-live-999")).toBe("API_KEY=***");
    expect(redact("订单 12 已同步")).toBe("订单 12 已同步");
  });

  it("masks the token after an auth scheme, not just the scheme word", () => {
    expect(redact("Authorization: Bearer ntn_abcdef1234567890")).toBe("Authorization: Bearer ***");
    expect(redact('{"authorization":"Bearer sk-live-XYZ123456"}')).toBe('{"authorization":"Bearer ***"}');
    expect(redact("authorization=Basic dXNlcjpwYXNz")).toBe("authorization=Basic ***");
    expect(redact("headers: Bearer abcdefgh12345678")).toBe("headers: Bearer ***");
  });

  it("masks key= / sign= in query strings, but not longer names that end in key", () => {
    expect(redact("GET https://poll.kuaidi100.com/poll/query.do?customer=C123&key=KEYVALUE99&sign=AB12CD"))
      .toBe("GET https://poll.kuaidi100.com/poll/query.do?customer=C123&key=***&sign=***");
    expect(redact('{"key":"abc123"}')).toBe('{"key":"***"}');
    expect(redact("mergeKey=amazon:250-1 signal=ok")).toBe("mergeKey=amazon:250-1 signal=ok");
  });

  it("masks tokens recognisable by shape and passwords in URLs", () => {
    expect(redact("notion token ntn_412345678901234567890 invalid")).toBe("notion token ntn_*** invalid");
    expect(redact("NOTION secret_ABCDEFGHIJKLMNOPQRSTUV rejected")).toBe("NOTION secret_*** rejected");
    expect(redact("key sk-ant-api03-abcdefghijklmnop used")).toBe("key sk-*** used");
    expect(redact("push ghp_abcdefghijklmnopqrstuvwxyz0123 failed")).toBe("push ghp_*** failed");
    expect(redact("imaps://me:hunter22pass@imap.qq.com:993")).toBe("imaps://me:***@imap.qq.com:993");
    // Ordinary words with the same start are left alone.
    expect(redact("secret_santa sk-1 Bearer x")).toBe("secret_santa sk-1 Bearer x");
  });
});

describe("logDir / localDay", () => {
  it("sits next to the database folder unless LOG_DIR says otherwise", () => {
    expect(logDir("/srv/board/pglite")).toBe(resolve("/srv/board/logs"));
    vi.stubEnv("LOG_DIR", "/var/log/board");
    expect(logDir("/srv/board/pglite")).toBe(resolve("/var/log/board"));
  });

  it("formats the local calendar day", () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });
});

describe("pruneLogs", () => {
  it("keeps the last N days and ignores other files", () => {
    const d = tmp();
    for (const day of ["2026-11-20", "2026-11-22", "2026-11-23", "2026-12-06"]) writeFileSync(join(d, `board-${day}.log`), "x");
    writeFileSync(join(d, "notes.txt"), "mine");
    const removed = pruneLogs(d, 14, "2026-12-06");
    expect(removed.sort()).toEqual(["board-2026-11-20.log", "board-2026-11-22.log"]);
    expect(listLogFiles(d).map((f) => f.day)).toEqual(["2026-12-06", "2026-11-23"]);
    expect(existsSync(join(d, "notes.txt"))).toBe(true);
  });
});

describe("startLogFile", () => {
  it("copies console output into today's file with level and masking", () => {
    const d = tmp();
    vi.stubEnv("LOG_DIR", d);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(startLogFile("/ignored/pglite")).toBe(d);
    expect(startLogFile("/ignored/pglite")).toBe(d); // idempotent
    console.log("API server listening on %s", "http://127.0.0.1:1");
    console.warn("slow request token=zzz999");
    console.error(new Error("boom\nsecond line"));
    const text = readFileSync(join(d, `board-${localDay()}.log`), "utf8");
    expect(text).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \[INFO\] API server listening on http:\/\/127\.0\.0\.1:1$/m);
    expect(text).toContain("[WARN] slow request token=***");
    expect(text).not.toContain("zzz999");
    expect(text).toContain("[ERROR] Error: boom\n    second line");
  });

  it("stops growing past LOG_MAX_MB with one note", () => {
    const d = tmp();
    vi.stubEnv("LOG_DIR", d);
    vi.stubEnv("LOG_MAX_MB", "0.001"); // ~1 KB
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    startLogFile("/x/pglite");
    for (let i = 0; i < 50; i++) console.log(`line ${i} ${"x".repeat(40)}`);
    const text = readFileSync(join(d, `board-${localDay()}.log`), "utf8");
    expect(text.length).toBeLessThan(1400);
    expect(text.match(/不再写入文件/g)).toHaveLength(1);
  });

  it("is off with LOG_FILE=0 and never throws when the folder is unusable", () => {
    const d = tmp();
    vi.stubEnv("LOG_DIR", d);
    vi.stubEnv("LOG_FILE", "0");
    expect(startLogFile("/x/pglite")).toBeNull();
    stopLogFileForTests();
    vi.stubEnv("LOG_FILE", "1");
    const file = join(d, "not-a-dir");
    writeFileSync(file, "");
    vi.stubEnv("LOG_DIR", join(file, "logs"));
    expect(startLogFile("/x/pglite")).toBeNull();
    expect(readdirSync(d)).toEqual(["not-a-dir"]);
  });
});
