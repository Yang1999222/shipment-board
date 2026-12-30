import { beforeEach, describe, expect, it } from "vitest";
import { checkRateLimit, resetRateLimits } from "../../server/rateLimit.ts";

describe("checkRateLimit", () => {
  beforeEach(() => {
    resetRateLimits();
    process.env.API_RATE_WINDOW_SEC = "60";
    process.env.API_RATE_MAX_MAIL_SYNC = "2";
  });

  it("allows until max then blocks", () => {
    expect(checkRateLimit("mail_sync").ok).toBe(true);
    expect(checkRateLimit("mail_sync").ok).toBe(true);
    const blocked = checkRateLimit("mail_sync");
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.retryAfterSec).toBeGreaterThan(0);
      // 给人看的：几秒以后再试，不带程序里的名字
      expect(blocked.message).toMatch(/^太频繁了，\d+ 秒后再试$/);
    }
  });

  it("isolates kinds", () => {
    expect(checkRateLimit("mail_sync").ok).toBe(true);
    expect(checkRateLimit("mail_sync").ok).toBe(true);
    expect(checkRateLimit("track_poll").ok).toBe(true);
  });
});
