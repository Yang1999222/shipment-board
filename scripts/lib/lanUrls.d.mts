import type { NetworkInterfaceInfo } from "node:os";

export function listensBeyondThisComputer(host?: string): boolean;
export function lanUrls(
  host: string,
  port: number,
  interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>,
): string[];
