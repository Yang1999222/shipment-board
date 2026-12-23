/** 现场生成一张只给 127.0.0.1 / localhost 用的自签证书（不依赖 openssl，仓库里不放私钥）。 */
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";

const tlv = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  const n = body.length;
  const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...len]), body]);
};
const seq = (...p: Buffer[]) => tlv(0x30, ...p);
const oid = (hex: string) => tlv(0x06, Buffer.from(hex, "hex"));
const TRUE = tlv(0x01, Buffer.from([255]));
const time = (d: Date) => tlv(0x17, Buffer.from(`${d.toISOString().slice(2, 19).replace(/[-:T]/g, "")}Z`));

export function makeTestCert(): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const sigAlg = seq(oid("2a8648ce3d040302")); // ecdsa-with-SHA256
  const name = seq(tlv(0x31, seq(oid("550403"), tlv(0x0c, Buffer.from("DEMO test mail server")))));
  const serial = randomBytes(8);
  serial[0] = (serial[0]! & 0x7f) | 1;
  const day = 86_400_000;
  const san = seq(tlv(0x82, Buffer.from("localhost")), tlv(0x87, Buffer.from([127, 0, 0, 1])));
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    sigAlg,
    name,
    seq(time(new Date(Date.now() - day)), time(new Date(Date.now() + 30 * day))),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    tlv(0xa3, seq(seq(oid("551d13"), TRUE, tlv(0x04, seq(TRUE))), seq(oid("551d11"), tlv(0x04, san)))),
  );
  const der = seq(tbs, sigAlg, tlv(0x03, Buffer.from([0]), sign("sha256", tbs, privateKey)));
  const cert = `-----BEGIN CERTIFICATE-----\n${der.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`;
  return { cert, key: privateKey.export({ type: "pkcs8", format: "pem" }) as string };
}
