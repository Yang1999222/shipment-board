/**
 * v2.34.1 USPS 条码单号（IMpb）。UPS Ground Saver（原 SurePost / Mail
 * Innovations）的包裹最后一段交给 USPS 派送，单号就是这种：22 位数字、
 * 92–95 开头（也有 26 位，或前面带 420 + 邮编的 30 / 34 位），最后一位是
 * USPS 的 mod-10 校验位。校验位对得上才算，免得把随便一串长数字当成单号。
 */

/** The name the board gives these packages. */
export const UPS_USPS_CARRIER = "UPS（USPS 派送）";

/** Strip the 「420 + ZIP」 routing prefix some labels print before the number. */
function stripZipPrefix(digits: string): string {
  if (/^420\d{5}9[2-5]\d{20}(\d{4})?$/.test(digits)) return digits.slice(8);
  if (/^420\d{9}9[2-5]\d{20}(\d{4})?$/.test(digits)) return digits.slice(12);
  return digits;
}

function checkDigitOk(n: string): boolean {
  let sum = 0;
  const body = n.slice(0, -1);
  for (let i = 0; i < body.length; i++) {
    const d = body.charCodeAt(body.length - 1 - i) - 48;
    sum += i % 2 === 0 ? d * 3 : d;
  }
  return (10 - (sum % 10)) % 10 === Number(n[n.length - 1]);
}

/** The bare IMpb number (spaces and ZIP prefix removed), or null. */
export function uspsImpb(raw: string): string | null {
  const digits = String(raw || "").replace(/[\s-]/g, "");
  if (!/^\d{22,34}$/.test(digits)) return null;
  const n = stripZipPrefix(digits);
  if (!/^9[2-5]\d{20}(\d{4})?$/.test(n)) return null;
  return checkDigitOk(n) ? n : null;
}

export function isUspsImpb(raw: string): boolean {
  return uspsImpb(raw) !== null;
}

/** Every IMpb number in a text, printed whole or in groups of four. */
export function findUspsImpb(text: string): string[] {
  const out: string[] = [];
  const re = /(?<![\d])(9[2-5]\d{2}(?:[ -]?\d{4}){4}[ -]?\d{2}(?:[ -]?\d{4})?)(?![\d])/g;
  for (const m of String(text || "").matchAll(re)) {
    // A 26-digit try may swallow a neighbour; fall back to the first 22.
    const whole = uspsImpb(m[1]!);
    const short = whole ? null : uspsImpb(m[1]!.replace(/[\s-]/g, "").slice(0, 22));
    const n = whole || short;
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}
