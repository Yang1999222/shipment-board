import { afterEach, describe, expect, it, vi } from "vitest";
import { ship24Provider } from "../scripts/providers/ship24.mjs";
import {
  queryWithActiveProvider,
  resolveProvider,
} from "../scripts/providers/index.mjs";

const TM = "TRACKINGMORE_API_KEY";
const S17 = `${"SEVENTEEN"}TRACK_API_KEY`;
const S24 = "SHIP24_API_KEY";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.TRACK_PROVIDER;
  delete process.env[TM];
  delete process.env[S17];
  delete process.env[S24];
});

describe("ship24Provider", () => {
  it("returns missing-key message without calling network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await ship24Provider.query("ABC1234567", undefined, "");
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/SHIP24_API_KEY/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps POST /trackers/track events newest-first", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            trackings: [
              {
                tracker: {
                  trackerId: "tid-1",
                  trackingNumber: "9400115901047177598206",
                },
                shipment: {
                  statusMilestone: "delivered",
                  statusCode: "delivery_delivered",
                },
                events: [
                  {
                    eventId: "e1",
                    status: "Info Received",
                    occurrenceDatetime: "2021-03-01T10:00:00",
                    order: 1,
                    location: "Origin",
                    courierCode: "us-post",
                    statusMilestone: "info_received",
                  },
                  {
                    eventId: "e2",
                    status: "Delivered to the addressee",
                    occurrenceDatetime: "2021-03-04T17:12:57",
                    order: 9,
                    location: "SAN RAFAEL, CA 94901",
                    courierCode: "us-post",
                    statusMilestone: "delivered",
                  },
                ],
              },
            ],
          },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await ship24Provider.query(
      "9400115901047177598206",
      "us-post",
      "apik_test",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/trackers/track");
    expect(init.headers.Authorization).toBe("Bearer apik_test");
    const body = JSON.parse(init.body);
    expect(body.trackingNumber).toBe("9400115901047177598206");
    expect(body.courierCode).toEqual(["us-post"]);
    expect(result.ok).toBe(true);
    expect(result.provider).toBe("ship24");
    expect(result.status).toBe("delivered");
    expect(result.carrier).toBe("us-post");
    expect(result.events?.[0]?.description).toMatch(/Delivered/);
    expect(result.events?.[1]?.description).toMatch(/Info Received/);
  });

  it("throws classified HTTP errors for auth failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            errors: [{ code: "unauthorized", message: "Invalid API key" }],
            data: null,
          }),
          { status: 401 },
        ),
      ),
    );
    await expect(
      ship24Provider.query("9400115901047177598206", undefined, "bad"),
    ).rejects.toThrow(/Ship24 401/);
  });
});

describe("resolveProvider ship24", () => {
  it("forces ship24 when key present", () => {
    process.env.TRACK_PROVIDER = "ship24";
    process.env[S24] = "apik_test";
    const resolved = resolveProvider();
    expect(resolved.provider.id).toBe("ship24");
    expect(resolved.reason).toBe("forced_ship24");
  });

  it("auto-selects ship24 when only that key exists", () => {
    process.env.TRACK_PROVIDER = "auto";
    process.env[S24] = "apik_test";
    const resolved = resolveProvider();
    expect(resolved.provider.id).toBe("ship24");
    expect(resolved.reason).toBe("auto_ship24");
  });

  it("keeps TrackingMore ahead of ship24 in auto", () => {
    process.env.TRACK_PROVIDER = "auto";
    process.env[TM] = "tm-key";
    process.env[S24] = "apik_test";
    expect(resolveProvider().provider.id).toBe("trackingmore");
  });
});

describe("queryWithActiveProvider ship24", () => {
  it("attaches auth errorClass on 401", async () => {
    process.env.TRACK_PROVIDER = "ship24";
    process.env[S24] = "apik_bad";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            errors: [{ code: "unauthorized", message: "Invalid API key" }],
            data: null,
          }),
          { status: 401 },
        ),
      ),
    );
    const result = await queryWithActiveProvider("9400115901047177598206");
    expect(result.ok).toBe(false);
    expect(result.errorClass).toBe("auth");
    expect(result.provider).toBe("ship24");
  });
});
