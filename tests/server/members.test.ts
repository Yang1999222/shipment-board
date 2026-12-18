/**
 * 成员 (v1.7.0): member accounts, their session cookies, and the audit actor.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs } from "../../server/db/schema.ts";
import { cachedMember } from "../../server/memberCache.ts";
import { actorFor, actorName, currentActor, runAs } from "../../server/identity.ts";
import {
  changeOwnPassword,
  createMember,
  listMembers,
  MemberError,
  refreshMemberCache,
  updateMember,
  verifyMemberLogin,
} from "../../server/services/members.ts";
import { issueSession, sessionSubject, verifySession } from "../../server/sessionCookie.ts";
import { hashPassword, verifyPassword } from "../../server/passwordHash.ts";

const SECRET = "board-access-password-for-tests";

describe("members", () => {
  let db: AppDb;
  let client: PGlite;

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    await refreshMemberCache(db);
  });
  afterAll(async () => {
    await client.close();
  });

  it("hashes passwords with a salt and checks them", async () => {
    const a = await hashPassword("correct horse");
    const b = await hashPassword("correct horse");
    expect(a).not.toBe(b);
    expect(a).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(a).not.toContain("correct");
    expect(await verifyPassword("correct horse", a)).toBe(true);
    expect(await verifyPassword("correct horsE", a)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });

  it("adds members; names are unique ignoring case and spaces; checks input", async () => {
    const m = await createMember(db, { name: "  Alice  ", password: "alice-pass-1" }, "admin");
    expect(m).toMatchObject({ name: "Alice", role: "member", disabled: false });
    expect(m).not.toHaveProperty("passwordHash");
    expect(cachedMember(m.id)?.name).toBe("Alice");

    const fails: Array<[Record<string, unknown>, string]> = [
      [{ name: "alice", password: "another-pass" }, "name_taken"],
      [{ name: "", password: "another-pass" }, "bad_name"],
      [{ name: "管理员", password: "another-pass" }, "bad_name"],
      [{ name: "x".repeat(33), password: "another-pass" }, "bad_name"],
      [{ name: "Bob", password: "short" }, "bad_password"],
      [{ name: "Bob", password: "long-enough", role: "owner" }, "bad_role"],
    ];
    for (const [input, code] of fails) {
      await expect(createMember(db, input, "admin")).rejects.toMatchObject({ code });
    }
    expect((await listMembers(db)).map((x) => x.name)).toEqual(["Alice"]);
  });

  it("logs in with name + password; not when wrong or disabled", async () => {
    const bob = await createMember(db, { name: "Bob", password: "bob-pass-12", role: "admin" }, "admin");
    expect((await verifyMemberLogin(db, "bob", "bob-pass-12"))?.id).toBe(bob.id);
    expect(await verifyMemberLogin(db, "Bob", "bob-pass-13")).toBeNull();
    expect(await verifyMemberLogin(db, "Nobody", "bob-pass-12")).toBeNull();
    await updateMember(db, bob.id, { disabled: true }, "admin");
    expect(await verifyMemberLogin(db, "Bob", "bob-pass-12")).toBeNull();
    await updateMember(db, bob.id, { disabled: false }, "admin");
    expect(await verifyMemberLogin(db, "Bob", "bob-pass-12")).not.toBeNull();
  });

  it("member session: valid only while the member is active and keeps the password", async () => {
    const carol = await createMember(db, { name: "Carol", password: "carol-pass-1" }, "admin");
    const version = cachedMember(carol.id)!.passwordVersion;
    const { value } = issueSession(SECRET, false, Date.now(), { id: carol.id, passwordVersion: version });
    expect(value).toMatch(/\.m[0-9a-f]{32}_\d+\./);
    expect(sessionSubject(value, SECRET)).toEqual({ kind: "member", id: carol.id, passwordVersion: version });
    expect(verifySession(value, "another-access-password")).toBe(false);

    // Changing the member id inside the cookie breaks the signature.
    const forged = value.replace(/\.m([0-9a-f])/, (_, c: string) => `.m${c === "a" ? "b" : "a"}`);
    expect(verifySession(forged, SECRET)).toBe(false);

    await updateMember(db, carol.id, { disabled: true }, "admin");
    expect(verifySession(value, SECRET)).toBe(false);
    await updateMember(db, carol.id, { disabled: false }, "admin");
    expect(verifySession(value, SECRET)).toBe(true);

    // A new password logs the old session out.
    await updateMember(db, carol.id, { password: "carol-pass-2" }, "admin");
    expect(verifySession(value, SECRET)).toBe(false);

    // The 管理员 session (access password) is unchanged.
    expect(sessionSubject(issueSession(SECRET, true).value, SECRET)).toEqual({ kind: "admin" });
  });

  it("own password change needs the current password", async () => {
    const dan = await createMember(db, { name: "Dan", password: "dan-pass-01" }, "admin");
    await expect(changeOwnPassword(db, dan.id, "wrong-one", "dan-pass-02")).rejects.toMatchObject({
      code: "wrong_password",
      status: 400,
    });
    await changeOwnPassword(db, dan.id, "dan-pass-01", "dan-pass-02");
    expect(await verifyMemberLogin(db, "Dan", "dan-pass-02")).not.toBeNull();
    expect(await verifyMemberLogin(db, "Dan", "dan-pass-01")).toBeNull();
    await expect(changeOwnPassword(db, dan.id, "dan-pass-02", "short")).rejects.toBeInstanceOf(MemberError);
  });

  it("renames keep the audit actor; the name shown is the current one", async () => {
    const eve = await createMember(db, { name: "Eve", password: "eve-pass-01" }, "admin");
    const who = { kind: "member" as const, id: eve.id, name: "Eve", role: "member" as const };
    expect(runAs(who, () => currentActor())).toBe(`member:${eve.id}`);
    expect(currentActor()).toBe("user");
    expect(actorFor({ kind: "admin", name: "管理员", role: "admin" })).toBe("admin");

    await updateMember(db, eve.id, { name: "Eve Li" }, `member:${eve.id}`);
    expect(actorName(`member:${eve.id}`)).toBe("Eve Li");
    expect(actorName("admin")).toBe("管理员");
    expect(actorName("user")).toBe("本机");
    expect(actorName("member:00000000-0000-0000-0000-000000000000")).toBe("已删除的成员");

    const rows = await db.select().from(auditLogs);
    const rename = rows.find((r) => r.action === "member.update" && r.objectId === eve.id);
    expect(rename).toMatchObject({ actor: `member:${eve.id}` });
    expect(rename?.summary).toContain("改名为「Eve Li」");
    expect(JSON.stringify(rows)).not.toMatch(/pass-0/);
  });
});
