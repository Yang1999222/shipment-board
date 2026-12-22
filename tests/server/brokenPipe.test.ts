import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestServer, type TestServer } from "./helpers/testServer.ts";

describe("启动看板的窗口没了", () => {
  let server: TestServer | null = null;
  beforeAll(async () => {
    server = await startTestServer({ name: "broken-pipe", env: { BOARD_API_TOKEN: "demo-pass-123456", TRACK_PROVIDER: "mock" } });
  });
  afterAll(() => server?.stop());

  it("照常回答，日志照写，不会循环报错写满日志", async () => {
    const { base, child, home } = server!;
    child.stdout!.destroy();
    child.stderr!.destroy();
    // 口令不对会打印一行，正好写到断开的管道上
    const wrong = () => fetch(`${base}/api/orders`, { headers: { "x-board-token": "not-this" } });
    expect((await wrong()).status).toBe(401);
    expect((await wrong()).status).toBe(401);
    await new Promise((r) => setTimeout(r, 1_000));
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    expect(child.exitCode).toBeNull();
    const dir = join(home, "logs");
    const log = readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")).join("");
    expect(log).toContain("错误的访问密码");
    expect(log).not.toContain("EPIPE");
    expect(log.length).toBeLessThan(20_000);
  });
});
