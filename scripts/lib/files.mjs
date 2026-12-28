/**
 * 删除和复制（v3.11.0）。看板的代码不直接用 fs 的 rmSync / cpSync：
 * Node 24 在 Windows 上把它们的路径按系统编码（中文系统是 GBK）去读，数据放在中文文件夹里时，
 * 有的名字读成了另一个名字，悄悄没删、没复制；有的读不通，整个程序直接退出。下面用到的几个函数没有这个毛病。
 */
import { copyFileSync, lstatSync, mkdirSync, readdirSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

function removeOnce(path) {
  if (!lstatSync(path).isDirectory()) return unlinkSync(path);
  for (const name of readdirSync(path)) removeOnce(join(path, name));
  rmdirSync(path);
}

/** 删文件或整个文件夹，本来就没有的不报错。Windows 上杀毒软件刚好开着它时，等一下再试（默认最多等半秒）。 */
export function removeSync(path, tries = 5) {
  for (let i = 1; ; i++) {
    try {
      return removeOnce(path);
    } catch (err) {
      if (err.code === "ENOENT") {
        // 整个没有了才算删完；删到一半别人动了里面的，再来一遍
        if (!lstatSync(path, { throwIfNoEntry: false })) return;
      } else if (!["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"].includes(err.code)) throw err;
      if (i >= tries) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * i);
    }
  }
}

/** 复制文件或整个文件夹；已经有的同名文件会被盖掉。 */
export function copySync(from, to) {
  const s = statSync(from);
  if (!s.isDirectory()) return copyFileSync(from, to);
  mkdirSync(to, { recursive: true, mode: s.mode & 0o777 });
  for (const name of readdirSync(from)) copySync(join(from, name), join(to, name));
}
