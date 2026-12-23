/**
 * The repository (every version pushed to GitHub) holds code and docs only:
 * no database, backups, logs, settings, Notion snapshots or other real data.
 * Real data lives in data/ and backups/ on the user's computer (gitignored).
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

function trackedFiles(): string[] | null {
  try {
    return execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\0")
      .filter(Boolean);
  } catch {
    return null; // not a git checkout (e.g. a copied folder): CI always is one
  }
}
const tracked = trackedFiles();
const files = tracked ?? [];

describe.skipIf(!tracked)("仓库里不放真实资料", () => {
  it("no data folders, snapshots, databases, backups, logs or env files are tracked", () => {
    const bad = files.filter(
      (f) =>
        /^(data|backups|logs|server\/data)\//.test(f) ||
        /(^|\/)(notion-snapshot|orders-snapshot)[^/]*\.json$/i.test(f) ||
        /\.snapshot\.json$/i.test(f) ||
        /\.(tar\.gz|tar\.gz\.enc|tgz|sqlite|db|log|key|pem|enc)$/i.test(f) ||
        /(^|\/)\.env$/.test(f) ||
        /(^|\/)(app-settings|provider-settings|storage-location|ai-settings|google|google-calendar-state|restore-pending)\.json$/.test(f) ||
        /(^|\/)secret\.key$/.test(f),
    );
    expect(bad).toEqual([]);
  });

  it("no unexpectedly large files (a data export would be)", () => {
    const allowed = new Set(["package-lock.json", "docs/CHANGELOG.md", "src/index.css"]);
    // Windows checks text out with CRLF; count those as LF so the limit is the same everywhere
    const size = (f: string) => readFileSync(f, "latin1").replaceAll("\r\n", "\n").length;
    const big = files.filter((f) => !allowed.has(f) && statSync(f).size > 120_000 && size(f) > 120_000);
    expect(big).toEqual([]);
  });

  it("test mail samples are synthetic (marked desensitized)", () => {
    const samples = files.filter((f) => /^p0\/samples\/emails\/.+\.json$/.test(f));
    expect(samples.length).toBeGreaterThan(0);
    for (const f of samples) {
      expect((JSON.parse(readFileSync(f, "utf8")) as { desensitized?: boolean }).desensitized, f).toBe(true);
    }
  });

  it("no real mailbox addresses or Notion page links in tracked text (v2.66.1)", () => {
    const text = files.filter((f) => /\.(ts|tsx|js|mjs|cjs|json|md|css|html|txt|ya?ml|example)$/i.test(f) && f !== "package-lock.json");
    const hits: string[] = [];
    for (const f of text) {
      const body = readFileSync(f, "utf8");
      // Numeric QQ / NetEase mailboxes are real accounts; placeholders use letters (you@qq.com) or example domains.
      if (/(?<![0-9A-Za-z])[0-9]{5,}@(qq|foxmail|163|126)\.com\b/i.test(body)) hits.push(`${f}: 数字邮箱`);
      // Notion page / database links carry real IDs; only placeholders (all zeros, 0123456789abcdef…) are allowed.
      for (const m of body.matchAll(/notion\.(?:so|site|com)\/[^\s)"'`]*?([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi)) {
        const id = m[1].replace(/-/g, "").toLowerCase();
        if (/[1-9a-f]/.test(id) && !/^(0123456789abcdef)+$/.test(id)) hits.push(`${f}: Notion 链接`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("postal tracking numbers (EMS / registered mail) are placeholders (v2.66.6)", () => {
    // Two letters + 9 digits + two letters (EN…JP, EX…HK, RR…CN) is the international
    // postal format; the first cleanups looked only for the ESECMJ… format and missed these.
    // Allowed: 123456789, or digits with a run of four zeros (EX000900001HK).
    const text = files.filter((f) => /\.(ts|tsx|js|mjs|cjs|json|md|css|html|txt|ya?ml|example)$/i.test(f) && f !== "package-lock.json");
    const hits: string[] = [];
    for (const f of text) {
      for (const m of readFileSync(f, "utf8").matchAll(/(?<![0-9A-Za-z])[A-Z]{2}([0-9]{9})[A-Z]{2}(?![0-9A-Za-z])/g)) {
        if (m[1] !== "123456789" && !m[1].includes("0000")) hits.push(`${f}: 邮政运单号 ${m[0].slice(0, 4)}…`);
      }
    }
    expect(hits).toEqual([]);
  });
});
