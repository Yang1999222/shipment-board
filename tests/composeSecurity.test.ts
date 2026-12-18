/** v2.36.2 Docker 配置：发布的端口只绑本机，数据库密码不写死在仓库里。 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8");

/** The `- "…"` entries under every `ports:` key. */
function publishedPorts(yaml: string): string[] {
  const out: string[] = [];
  const lines = yaml.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)ports:\s*$/.exec(lines[i]!);
    if (!m) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const item = /^\s*-\s*["']?([^"'#]+?)["']?\s*(#.*)?$/.exec(lines[j]!);
      if (!item) break;
      out.push(item[1]!.trim());
    }
  }
  return out;
}

describe("Docker 配置", () => {
  for (const file of ["compose.yaml", "docker-compose.yml"]) {
    it(`${file}: every published port is bound to 127.0.0.1`, () => {
      const ports = publishedPorts(read(file));
      expect(ports.length).toBeGreaterThan(0);
      for (const p of ports) expect(p).toMatch(/^127\.0\.0\.1:/);
    });
  }

  it("docker-compose.yml: the Postgres password comes from .env and is required", () => {
    const yaml = read("docker-compose.yml");
    const line = yaml.split("\n").find((l) => /^\s*POSTGRES_PASSWORD:/.test(l));
    expect(line).toBeDefined();
    expect(line).toMatch(/POSTGRES_PASSWORD:\s*\$\{POSTGRES_PASSWORD:\?/);
  });

  it("no default database password is written anywhere in the config", () => {
    for (const f of ["docker-compose.yml", "drizzle.config.ts", ".env.example"]) {
      expect(read(f)).not.toMatch(/wuliu:wuliu@|POSTGRES_PASSWORD:\s*wuliu\b|POSTGRES_PASSWORD=\S/);
    }
  });

  it("the port reader understands the usual forms", () => {
    expect(publishedPorts('svc:\n    ports:\n      - "127.0.0.1:1:1"\n      - 2:2 # note\n    volumes:\n')).toEqual(["127.0.0.1:1:1", "2:2"]);
  });
});
