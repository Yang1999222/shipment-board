/**
 * Member passwords (v1.7.0): scrypt with a random salt.
 * Stored as `scrypt$<N>$<r>$<p>$<salt b64url>$<hash b64url>`, so the cost can
 * be raised later without breaking existing hashes.
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 32;
export const MIN_MEMBER_PASSWORD = 8;
export const MAX_MEMBER_PASSWORD = 256;

function scrypt(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

const opts = (n: number, r: number, p: number): ScryptOptions => ({ N: n, r, p, maxmem: 256 * n * r });

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, opts(N, R, P));
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [n, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  if (![n, r, p].every((x) => Number.isInteger(x) && x > 0) || n > 2 ** 20) return false;
  const salt = Buffer.from(parts[4]!, "base64url");
  const want = Buffer.from(parts[5]!, "base64url");
  if (!want.length) return false;
  const got = await scrypt(password, salt, want.length, opts(n, r, p));
  return timingSafeEqual(got, want);
}

/** Spend the same time as a real check when there is no such member. */
let dummy: Promise<string> | null = null;
export async function burnPasswordCheck(password: string): Promise<void> {
  dummy ??= hashPassword("not-a-member-password");
  await verifyPassword(password, await dummy);
}

export function passwordProblem(password: string): string | null {
  if (password.length < MIN_MEMBER_PASSWORD) return `密码至少 ${MIN_MEMBER_PASSWORD} 位`;
  if (password.length > MAX_MEMBER_PASSWORD) return `密码最多 ${MAX_MEMBER_PASSWORD} 位`;
  return null;
}
