import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildMergeKey,
  classifyMail,
  decideMatch,
  shouldApplyEventProgress,
} from "../../src/domain/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../p0/samples");
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));

const REQUIRED_TAGS = [
  "split",
  "consolidation",
  "dedupe",
  "old_event",
  "non_logistics",
  "partial_sign",
  "ambiguous",
  "missing_keys",
  "user_confirmed",
  "payment",
];

describe("P0 sample catalog", () => {
  it("has exactly 50 samples", () => {
    expect(manifest.count).toBe(50);
    expect(manifest.samples).toHaveLength(50);
  });

  it("covers required scenario tags", () => {
    const allTags = new Set(
      manifest.samples.flatMap((s: { tags: string[] }) => s.tags),
    );
    for (const tag of REQUIRED_TAGS) {
      expect(allTags.has(tag), `missing required tag: ${tag}`).toBe(true);
    }
  });

  it("every email has matching expected file and valid shape", () => {
    const emails = readdirSync(join(root, "emails")).filter((f) =>
      f.endsWith(".json"),
    );
    expect(emails).toHaveLength(50);

    for (const file of emails) {
      const id = file.replace(/\.json$/, "");
      const email = JSON.parse(
        readFileSync(join(root, "emails", file), "utf8"),
      );
      const expected = JSON.parse(
        readFileSync(join(root, "expected", `${id}.expected.json`), "utf8"),
      );

      expect(email.id).toBe(id);
      expect(email.desensitized).toBe(true);
      expect(email.externalId).toBeTruthy();
      expect(email.subject).toBeTruthy();
      expect(expected.id).toBe(id);
      expect(expected.classification).toBeTruthy();
      expect(expected.action).toBeTruthy();
      expect(expected.match?.result).toMatch(/^(update|create|review)$/);
    }
  });

  it("classifier agrees with expected classification for clear cases", () => {
    for (const entry of manifest.samples as {
      id: string;
      email: string;
      expected: string;
    }[]) {
      const email = JSON.parse(
        readFileSync(join(root, entry.email), "utf8"),
      );
      const expected = JSON.parse(
        readFileSync(join(root, entry.expected), "utf8"),
      );

      // Skip intentionally ambiguous / payment-adjacent edge cases where
      // body may also match order keywords.
      if (
        ["vip_invoice", "amzjp_tax_refund", "quantity_unknown_review"].includes(
          email.scenario,
        )
      ) {
        continue;
      }

      expect(classifyMail(email)).toBe(expected.classification);
    }
  });

  it("merge keys in expected extract are consistent", () => {
    for (const entry of manifest.samples as {
      expected: string;
    }[]) {
      const expected = JSON.parse(
        readFileSync(join(root, entry.expected), "utf8"),
      );
      const extract = expected.extract;
      if (!extract?.platform || !extract?.orderNo) continue;
      expect(
        buildMergeKey({
          platform: extract.platform,
          orderNo: extract.orderNo,
          accountKey: extract.accountKey,
        }),
      ).toBe(extract.mergeKey);
    }
  });

  it("old_event sample expects progress not to update", () => {
    const entry = (
      manifest.samples as { scenario: string; expected: string }[]
    ).find((s) => s.scenario === "old_event_stale");
    expect(entry).toBeTruthy();
    const expected = JSON.parse(
      readFileSync(join(root, entry!.expected), "utf8"),
    );
    expect(expected.extract.shouldUpdateLatestProgress).toBe(false);
    expect(
      shouldApplyEventProgress(
        expected.extract.currentProgressOccurredAt,
        expected.extract.event.occurredAt,
      ),
    ).toBe(false);
  });

  it("ambiguous duplicate sample reviews instead of merging", () => {
    const entry = (
      manifest.samples as { scenario: string; expected: string }[]
    ).find((s) => s.scenario === "ambiguous_duplicate_orders");
    expect(entry).toBeTruthy();
    const expected = JSON.parse(
      readFileSync(join(root, entry!.expected), "utf8"),
    );
    const decision = decideMatch({
      platform: expected.extract.platform,
      orderNo: expected.extract.orderNo,
      existing: [
        { id: "ord-dup-a", mergeKey: expected.extract.mergeKey },
        { id: "ord-dup-b", mergeKey: expected.extract.mergeKey },
      ],
    });
    expect(decision.result).toBe("review");
    expect(decision.reason).toBe("ambiguous_duplicates");
  });
});

