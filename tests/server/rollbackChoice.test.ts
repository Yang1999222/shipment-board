/** 回到上个版本：数升级后录了什么、给建议、窗口里的选项；.bat 里跳转前的部分只有英文字符。 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createMemoryDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orders } from "../../server/db/schema.ts";
import { ageText, choiceLines, enteredSince, enteredText, parseChoice, snapshotTime, suggest } from "../../scripts/lib/rollbackChoice.mjs";

const HOUR = 3_600_000;

describe("回退窗口", () => {
  it("只数升级之后人录的；后台自动做的不算；旧版本没有的表跳过", async () => {
    const { db, client } = await createMemoryDb();
    await applyMigrations(db);
    const since = new Date("2026-12-20T00:00:00Z");
    const [before, after] = [new Date("2026-12-19T00:00:00Z"), new Date("2026-12-21T00:00:00Z")];
    await db.insert(orders).values({ platform: "淘宝", orderNo: "DEMO-A", createdAt: before });
    const log = (actor: string, createdAt: Date) => ({ actor, action: "demo", objectType: "order", summary: "演示", createdAt });
    await db.insert(auditLogs).values([log("本机", before), log("poller", after), log("system", after)]);
    expect(await enteredSince(client, since)).toEqual({ added: [], changes: 0 });

    await db.insert(orders).values({ platform: "淘宝", orderNo: "DEMO-B", createdAt: after });
    await db.insert(auditLogs).values(log("本机", after));
    await db.execute(sql`DROP TABLE sale_lines, sales, listings CASCADE`);
    const entered = await enteredSince(client, since);
    expect(entered).toEqual({ added: [{ label: "订单", unit: "个", count: 1 }], changes: 1 });
    expect(enteredText(entered)).toBe("升级后新增：订单 1 个。");
    await client.close();
  }, 60_000);

  it("录过、改过，或用了一天以上建议只退代码；刚升级什么都没录建议一起退", () => {
    const none = { added: [], changes: 0 };
    expect(suggest(HOUR, none)).toBe("both");
    expect(suggest(25 * HOUR, none)).toBe("code");
    expect(suggest(HOUR, { added: [], changes: 3 })).toBe("code");
    expect(suggest(HOUR, { added: [{ label: "订单", unit: "个", count: 1 }], changes: 0 })).toBe("code");
    expect(suggest(HOUR, null)).toBe("both");
    expect([ageText(HOUR / 2), ageText(5 * HOUR), ageText(50 * HOUR)]).toEqual(["不到 1 小时", " 5 小时", " 2 天"]);
  });

  it("两个选项都写清后果，建议只标在一个上；1、2 以外都算取消", () => {
    const text = choiceLines({ target: "3.0.2", when: "2026/12/22 10:00:00", pick: "code", hidden: true }).join("\n");
    expect(text.match(/（建议）/g)).toHaveLength(1);
    expect(text).toMatch(/只退代码，数据留着（建议）/);
    expect(text).toMatch(/v3\.0\.2 看不到新版本才有的内容/);
    expect(text).toMatch(/另存一份/);
    expect(["1", " 2 ", "２", "", "y", "12"].map(parseChoice)).toEqual(["code", "both", "both", null, null, null]);
  });

  it("升级时间看备份文件名，不看文件修改时间", () => {
    const other = new Date(0);
    expect(snapshotTime("pglite-upgrade-3.0.2-to-3.1.0-2026-12-22T11-56-10-364Z.tar.gz.enc", other).toISOString()).toBe("2026-12-22T11:56:10.364Z");
    expect(snapshotTime("别的名字.tar.gz", other)).toBe(other);
  });

  it(".bat 里 :run 之前只有英文字符（UTF-8 代码页下 goto 会从半句中文接着读）", () => {
    for (const f of ["回到上个版本.bat", "升级看板.bat"]) {
      const text = readFileSync(f, "latin1");
      const head = text.slice(0, text.indexOf("\n:run"));
      expect(head.length, f).toBeGreaterThan(300);
      expect([...head].filter((c) => c.charCodeAt(0) > 127), f).toEqual([]);
    }
  });
});
