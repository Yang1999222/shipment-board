import { describe, expect, it, vi } from "vitest";
import { seventeenTrackProvider } from "../scripts/providers/seventeentrack.mjs";

describe("17TRACK provider", () => {
  it("requires api key", async () => {
    const result = await seventeenTrackProvider.query("SF123", "顺丰", "");
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/SEVENTEENTRACK_API_KEY/);
  });

  it("maps realtime accepted events", async () => {
    const sample = {
      data: {
        accepted: [
          {
            number: "270434455123",
            track_info: {
              latest_status: { status: "InTransit", stage: "Departure" },
              tracking: {
                providers: [
                  {
                    provider: { key: 100003, name: "Fedex" },
                    events: [
                      {
                        time_iso: "2023-08-14T00:00:00-05:00",
                        description: "At local FedEx facility",
                        location: "ANCHORAGE, AK, US",
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      },
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(sample),
      })),
    );

    const result = await seventeenTrackProvider.query(
      "270434455123",
      "",
      "test-key",
    );
    expect(result.ok).toBe(true);
    expect(result.provider).toBe("17track");
    expect(result.carrier).toBe("Fedex");
    expect(result.events[0]?.description).toMatch(/FedEx/);

    vi.unstubAllGlobals();
  });
});
