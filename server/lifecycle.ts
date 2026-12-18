/**
 * Restart from the page (after a restore, or to finish a 数据存放位置 move).
 *
 * The launcher (scripts/launch.mjs, 双击「物流看板」) sets BOARD_SUPERVISED=1
 * and starts the server again when it exits with RESTART_EXIT_CODE. Started
 * any other way (npm run dev / server, Docker) there is nobody to start it
 * again, so the page says to reopen it instead.
 */
import { randomBytes } from "node:crypto";

export const RESTART_EXIT_CODE = 75;
/**
 * v2.6.0: the code was switched to a new version from the page. The launcher
 * runs the new scripts/launch.mjs (install, build, start) instead of only
 * starting the server again.
 */
export const UPGRADE_EXIT_CODE = 76;

/** Changes on every start: the page waits for a new one after a restart. */
export const BOOT_ID = randomBytes(6).toString("hex");

let shutdown: ((reason: string, code: number) => Promise<void> | void) | null = null;

export function setShutdownHandler(fn: (reason: string, code: number) => Promise<void> | void) {
  shutdown = fn;
}

export function canRestart(): boolean {
  return process.env.BOARD_SUPERVISED === "1" && shutdown !== null;
}

/** Exit for a restart shortly after the response is sent. */
export function scheduleRestart(reason: string): boolean {
  if (!canRestart()) return false;
  console.log(`[restart] ${reason}：看板正在重启…`);
  setTimeout(() => void shutdown?.(`restart: ${reason}`, RESTART_EXIT_CODE), 300).unref?.();
  return true;
}

/**
 * v2.62.0: started from the desktop shortcut in the background (launch.mjs
 * --background): there is no window to close, so the page offers 「关闭看板」.
 */
export function runsInBackground(): boolean {
  return process.env.BOARD_BACKGROUND === "1";
}

/** Exit with 0 shortly after the response is sent; the launcher then exits too. */
export function scheduleStop(reason: string): boolean {
  if (!canRestart()) return false;
  console.log(`[stop] ${reason}：看板正在关闭…`);
  setTimeout(() => void shutdown?.(`stop: ${reason}`, 0), 300).unref?.();
  return true;
}

/** Exit so the launcher upgrades (see UPGRADE_EXIT_CODE). */
export function scheduleUpgradeRestart(reason: string): boolean {
  if (!canRestart()) return false;
  console.log(`[upgrade] ${reason}：看板正在关闭，用新版本重新启动…`);
  setTimeout(() => void shutdown?.(`upgrade: ${reason}`, UPGRADE_EXIT_CODE), 500).unref?.();
  return true;
}
