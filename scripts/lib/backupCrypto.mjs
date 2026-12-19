/**
 * 备份加密 (optional): a backup password turns `pglite-….tar.gz` into
 * `pglite-….tar.gz.enc`, so a copy on a cloud drive or USB stick is unreadable
 * without it.
 *
 * File: MAGIC (8) | salt (16) | iv (12) | tag (16) | AES-256-GCM ciphertext.
 * Key: scrypt(password, salt, N=2^15, r=8, p=1). MAGIC is authenticated too.
 *
 * Password: BACKUP_PASSWORD in .env wins; otherwise the one saved on the
 * settings page (`backup.password` in app-settings.json, mode 0600, beside the
 * data, never inside a backup).
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { openField, secretKeyPath } from "./secretBox.mjs";

export const ENC_SUFFIX = ".enc";
export const MIN_PASSWORD = 8;
const MAGIC = Buffer.from("SSBKENC1", "latin1");
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const HEAD = MAGIC.length + 16 + 12 + 16;

function key(password, salt) {
  return scryptSync(String(password).normalize("NFC"), salt, 32, SCRYPT);
}

/** True when `data` (a Buffer) is an encrypted backup. */
export function isEncrypted(data) {
  return data.length >= HEAD && data.subarray(0, MAGIC.length).equals(MAGIC);
}

export function encryptBackup(data, password) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(password, salt), iv);
  cipher.setAAD(MAGIC);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

export class BackupPasswordError extends Error {
  /** @param {"password_needed" | "wrong_password"} code */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Plain data back; throws BackupPasswordError without / with a wrong password (or a damaged file). */
export function decryptBackup(data, password) {
  if (!password) throw new BackupPasswordError("password_needed", "这份备份加密了，需要备份密码才能打开。");
  if (!isEncrypted(data)) throw new BackupPasswordError("wrong_password", "这不是加密的备份文件（或者文件损坏了）。");
  let o = MAGIC.length;
  const salt = data.subarray(o, (o += 16));
  const iv = data.subarray(o, (o += 12));
  const tag = data.subarray(o, (o += 16));
  try {
    const d = createDecipheriv("aes-256-gcm", key(password, salt), iv, { authTagLength: 16 });
    d.setAAD(MAGIC);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data.subarray(o)), d.final()]);
  } catch {
    throw new BackupPasswordError("wrong_password", "备份密码不对（或者备份文件损坏了），打不开这份备份。");
  }
}

/** The backup's plain .tar.gz bytes, decrypting when needed. */
export function readBackupFile(file, password) {
  const data = readFileSync(file);
  return isEncrypted(data) ? decryptBackup(data, password) : data;
}

/** BACKUP_PASSWORD, else the page's saved one in `settingsPath`, else null. */
export function backupPasswordFrom(env, settingsPath) {
  const fromEnv = String(env.BACKUP_PASSWORD || "").trim();
  if (fromEnv) return fromEnv;
  if (!settingsPath || !existsSync(settingsPath)) return null;
  try {
    const pw = JSON.parse(readFileSync(settingsPath, "utf8"))?.backup?.password;
    const text = openField(pw, secretKeyPath(settingsPath, env)).text;
    return text && text.trim() ? text.trim() : null;
  } catch {
    return null;
  }
}
