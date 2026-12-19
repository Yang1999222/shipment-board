/**
 * v2.66.5 moved here from server/services/secretBox.ts so scripts (provider
 * settings) and the server share one implementation.
 *
 * v2.27.0 在本机加密保存密钥（邮箱授权码）：AES-256-GCM，钥匙是 data/ 里的 secret.key
 * （32 字节随机数，第一次用时生成，权限 0600；SECRET_KEY_PATH 可以改位置）。
 *
 * 作用是：设置文件被拷走、发给别人、进了备份时，看不到明文。拿到整台电脑（同时拿到
 * secret.key）的人仍然能解开——这只是「不以明文落盘」，不是防本机管理员。
 * 钥匙丢了或换了：解不开就当没存，页面提示重新填。
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** @typedef {{ v: 1, iv: string, tag: string, data: string }} SealedBox */

export function secretKeyPath(settingsPath, env = process.env) {
  const fromEnv = String(env?.SECRET_KEY_PATH || "").trim();
  return resolve(fromEnv || resolve(dirname(settingsPath), "secret.key"));
}

const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function decodeBase64Strict(value) {
  if (typeof value !== "string" || value.length % 4 !== 0 || !STRICT_BASE64_RE.test(value)) {
    return null;
  }
  const buf = Buffer.from(value, "base64");
  return buf.toString("base64") === value ? buf : null;
}

function readKey(path) {
  if (!existsSync(path)) return null;
  try {
    const hex = readFileSync(path, "utf8").trim();
    return /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, "hex") : null;
  } catch {
    return null;
  }
}

function keyFor(path, create) {
  const have = readKey(path);
  if (have || !create) return have;
  mkdirSync(dirname(path), { recursive: true });
  const key = randomBytes(32);
  writeFileSync(path, `${key.toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* Windows */
  }
  return readKey(path);
}

export function seal(plain, keyPath) {
  let key;
  try {
    key = keyFor(keyPath, true);
  } catch {
    // 另一个进程刚好同时生成了（flag wx）：读它的
    key = readKey(keyPath);
  }
  if (!key) throw new Error("无法生成本机加密钥匙");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return { v: 1, iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") };
}

/** 解不开（钥匙不对、被改过、格式坏了）返回 null。 */
export function open(box, keyPath) {
  if (!isSealedBox(box)) return null;
  const key = keyFor(keyPath, false);
  if (!key) return null;
  const iv = decodeBase64Strict(box.iv);
  const tag = decodeBase64Strict(box.tag);
  const data = decodeBase64Strict(box.data);
  if (!iv || !tag || !data || iv.length !== 12 || tag.length !== 16) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function isSealedBox(v) {
  const b = v;
  return Boolean(b && b.v === 1 && typeof b.iv === "string" && typeof b.tag === "string" && typeof b.data === "string");
}

/**
 * v2.66.5 A secret field as stored: a sealed box, or plain text from before it
 * was encrypted. Returns the text (null when it cannot be opened) and whether
 * it was still plain, so the caller can rewrite the file encrypted.
 */
export function openField(v, keyPath) {
  if (typeof v === "string") return { text: v.trim() || null, plain: Boolean(v.trim()) };
  if (isSealedBox(v)) return { text: open(v, keyPath), plain: false };
  return { text: null, plain: false };
}
