import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/index.css", "utf8");

describe("disabled button cursor", () => {
  it("never uses the spinning wait cursor", () => {
    expect(css).not.toMatch(/cursor:\s*wait/);
  });

  it("disabled primary buttons show not-allowed, busy ones show progress", () => {
    expect(css).toMatch(/\.btn-primary:disabled\s*\{[^}]*cursor:\s*not-allowed/);
    expect(css).toMatch(/\.btn-primary\[aria-busy="true"\]\s*\{[^}]*cursor:\s*progress/);
  });
});
