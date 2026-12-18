/**
 * 设置 →「数据接入」: the examples the page shows, run exactly as a user would
 * paste them: Windows PowerShell on Windows (CI), curl elsewhere. Chinese must
 * arrive intact, with and without an access password.
 */
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { INTAKE_SAMPLE, PASSWORD_PLACEHOLDER, intakeExamples } from "../../src/lib/dataIntake.ts";
import { startTestServer, type TestServer } from "./helpers/testServer.ts";

const win = process.platform === "win32";
const hasCurl = !win && spawnSync("curl", ["--version"], { stdio: "ignore" }).status === 0;
const TOKEN = "intake-example-password-1";

function run(script: string): { code: number | null; out: string } {
  const r = win
    ? spawnSync(
        "powershell.exe",
        // -EncodedCommand (UTF-16LE): the same text a paste into the console gives.
        ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
        { encoding: "utf8", timeout: 60_000 },
      )
    : spawnSync("sh", ["-c", script], { encoding: "utf8", timeout: 60_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe.skipIf(!win && !hasCurl)(`数据接入 examples (${win ? "PowerShell" : "curl"})`, () => {
  const servers: TestServer[] = [];
  afterAll(async () => {
    for (const s of servers) await s.stop();
  }, 30_000);

  for (const auth of [false, true]) {
    it(`${auth ? "with" : "without"} an access password: the mail arrives with its Chinese intact`, async () => {
      const server = await startTestServer({
        name: `intake-${auth ? "auth" : "open"}`,
        portBase: auth ? 43620 : 43540,
        env: auth ? { BOARD_API_TOKEN: TOKEN } : {},
      });
      servers.push(server);
      const ex = intakeExamples(server.base, auth);
      const script = (win ? ex.powershell : ex.curl).replaceAll(PASSWORD_PLACEHOLDER, TOKEN);
      const r = run(script);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toMatch(/inserted"?\s*[:=]\s*1/);

      const res = await fetch(`${server.base}/api/mail/sources?limit=5`, {
        headers: auth ? { "X-Board-Token": TOKEN } : {},
      });
      const body = (await res.json()) as { sources: { subject: string; rawText: string }[] };
      expect(body.sources).toHaveLength(1);
      expect(body.sources[0]!.subject).toBe(INTAKE_SAMPLE.subject);
      expect(body.sources[0]!.rawText.replace(/\r\n/g, "\n")).toBe(INTAKE_SAMPLE.text);
    }, 90_000);
  }
});
