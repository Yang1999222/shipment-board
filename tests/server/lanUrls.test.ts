import { describe, expect, it } from "vitest";
import type { NetworkInterfaceInfo } from "node:os";
import { lanUrls, listensBeyondThisComputer } from "../../scripts/lib/lanUrls.mjs";

const nic = (address: string, family: "IPv4" | "IPv6", internal = false) =>
  ({ address, family, internal, netmask: "", mac: "", cidr: null }) as unknown as NetworkInterfaceInfo;

describe("who can reach the board (API_HOST)", () => {
  it("loopback means this computer only", () => {
    for (const host of ["127.0.0.1", "localhost", "::1", "[::1]", "127.0.1.1", "", undefined]) {
      expect(listensBeyondThisComputer(host)).toBe(false);
    }
    for (const host of ["0.0.0.0", "::", "192.168.1.5"]) {
      expect(listensBeyondThisComputer(host)).toBe(true);
    }
  });

  it("all network cards: this computer's IPv4 addresses, not loopback / link-local / IPv6", () => {
    const interfaces = {
      lo: [nic("127.0.0.1", "IPv4", true), nic("::1", "IPv6", true)],
      wlan: [nic("192.168.1.23", "IPv4"), nic("fe80::1", "IPv6")],
      eth: [nic("10.0.0.8", "IPv4"), nic("169.254.3.4", "IPv4")],
    };
    expect(lanUrls("0.0.0.0", 43125, interfaces)).toEqual([
      "http://192.168.1.23:43125/",
      "http://10.0.0.8:43125/",
    ]);
    expect(lanUrls("::", 43125, interfaces)).toHaveLength(2);
  });

  it("one address: that address; this computer only: none", () => {
    expect(lanUrls("192.168.1.5", 43125, {})).toEqual(["http://192.168.1.5:43125/"]);
    expect(lanUrls("fd00::5", 43125, {})).toEqual(["http://[fd00::5]:43125/"]);
    expect(lanUrls("127.0.0.1", 43125, { wlan: [nic("192.168.1.23", "IPv4")] })).toEqual([]);
  });
});
