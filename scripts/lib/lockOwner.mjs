/**
 * 占用标记（data/pglite.lock.json）的主人还在不在（v3.11.0）。
 *
 * 只看编号在不在不够：关机时看板来不及放掉标记，下次开机这个编号可能给了别的程序，看板就以为自己还开着，一直打不开。
 * 所以编号还在时再看一眼：不是 node，或者是写标记之后很久才启动的，就不是原来那个看板。
 * 查不出来的当它还在：宁可多拦一次，不能让两个看板一起写一个数据库。
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** 刚写的标记不用查：编号不会这么快换人；几个窗口同时打开时也不用各查一遍 */
const FRESH_MS = 60_000;
/** 晚这么多才算不是它：启动到写标记之间电脑对时，差不到这么多 */
const LATE_MS = 10 * 60_000;

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // 有这个程序，只是没有权限动它（比如用管理员身份打开的看板）
    return err.code === "EPERM";
  }
}

/** 这个编号现在是什么程序、什么时候启动的（毫秒）；查不到是 null */
function lookUp(pid) {
  const run = (cmd, args) => {
    const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 10_000, windowsHide: true, env: { ...process.env, LC_ALL: "C" } });
    return r.status === 0 ? r.stdout.trim() : "";
  };
  try {
    if (process.platform === "win32") {
      const [name, since] = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$p = Get-Process -Id ${pid} -ErrorAction Stop; $p.ProcessName; if ($p.StartTime) { $p.StartTime.ToUniversalTime().ToString('o') }`]).split(/\r?\n/);
      return name ? { name, startedAt: Date.parse(since ?? "") } : null;
    }
    if (process.platform === "linux") {
      const name = readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim() || readFileSync(`/proc/${pid}/comm`, "utf8").trim();
      const boot = Number(/^btime (\d+)/m.exec(readFileSync("/proc/stat", "utf8"))?.[1]);
      const ticks = Number(readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "").split(" ")[19]);
      return name ? { name, startedAt: (boot + ticks / 100) * 1000 } : null;
    }
    const line = run("ps", ["-p", String(pid), "-o", "lstart=,args="]);
    return line ? { name: line.slice(24).trim(), startedAt: Date.parse(line.slice(0, 24)) } : null;
  } catch {
    return null;
  }
}

export function ownerAlive(lock, look = lookUp) {
  const pid = Number(lock?.pid);
  if (!pidAlive(pid)) return false;
  if (pid === process.pid) return true;
  const at = Date.parse(lock.acquiredAt ?? "");
  if (Date.now() - at < FRESH_MS) return true;
  const now = look(pid);
  if (!now) return true;
  return /(^|[^a-z])(node|bun)/i.test(now.name) && !(now.startedAt - at > LATE_MS);
}
