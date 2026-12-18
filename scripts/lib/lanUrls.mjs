/**
 * Where other computers can open the board, for the launcher's black window,
 * the server log and 设置 →「访问与登录」.
 *
 * API_HOST 127.0.0.1 / localhost / ::1 (the default) means this computer only.
 * 0.0.0.0 / :: means every network card: list this computer's IPv4 addresses,
 * which are easier to type than IPv6. Link-local 169.254.x.x is skipped: it
 * means "no network yet", and nobody else can reach it.
 */
import { networkInterfaces } from "node:os";

function bare(host) {
  return String(host ?? "").trim().toLowerCase().replace(/^\[|\]$/g, "");
}

export function listensBeyondThisComputer(host = "127.0.0.1") {
  const h = bare(host);
  return !(h === "" || h === "localhost" || h === "::1" || /^127\./.test(h));
}

export function lanUrls(host, port, interfaces = networkInterfaces()) {
  const h = bare(host);
  if (!listensBeyondThisComputer(h)) return [];
  if (h !== "0.0.0.0" && h !== "::") return [`http://${h.includes(":") ? `[${h}]` : h}:${port}/`];
  const urls = [];
  for (const list of Object.values(interfaces)) {
    for (const a of list || []) {
      if (a.internal || a.family !== "IPv4" || a.address.startsWith("169.254.")) continue;
      urls.push(`http://${a.address}:${port}/`);
    }
  }
  return urls;
}
