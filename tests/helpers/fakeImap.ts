/**
 * 假的收信服务器：本机随机端口，真的 TLS、真的 IMAP 命令，支持几个账号。
 * 只实现看板收信用得到的：登录、选收件箱、按 UID / 日期 / 未读 / 信头搜索、取信、退出。
 */
import { createServer, type TLSSocket } from "node:tls";
import type { AddressInfo } from "node:net";
import { makeTestCert } from "./testCert.ts";

export type FakeMail = { uid: number; date: Date; seen: boolean; raw: string };
export type FakeAccount = {
  pass: string;
  uidValidity: number;
  mails: FakeMail[];
  /** 读到这一封时断开（前面的已经给了） */
  dropAtUid: number | null;
  /** 登录成功的次数、登录被拒的次数、给出正文的 UID（按次序） */
  logins: number;
  refused: number;
  fetched: number[];
  searches: string[];
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const imapDate = (d: Date) => `${String(d.getUTCDate()).padStart(2, " ")}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${d.toISOString().slice(11, 19)} +0000`;
const quote = (s: string) => `"${s.replace(/["\\]/g, "\\$&")}"`;

/** 一行命令拆成词；引号里的算一个词，字面量在读的时候已经换成引号。 */
const words = (line: string) => [...line.matchAll(/"((?:[^"\\]|\\.)*)"|([^\s"]+)/g)].map((m) => m[1]?.replace(/\\(.)/g, "$1") ?? m[2]!);

function inSet(set: string, uid: number, max: number): boolean {
  return set.split(",").some((part) => {
    const [a, b = a] = part.split(":").map((x) => (x === "*" ? max : Number(x)));
    return uid >= Math.min(a!, b!) && uid <= Math.max(a!, b!);
  });
}

/** pair：几台假服务器共用一张证书，看板才都信得过。 */
export async function startFakeImap(pair = makeTestCert()) {
  const { cert, key } = pair;
  const accounts = new Map<string, FakeAccount>();
  const sockets = new Set<TLSSocket>();
  let connections = 0;

  const server = createServer({ cert, key }, (sock) => {
    sockets.add(sock);
    let me: FakeAccount | null = null;
    let buf = Buffer.alloc(0);
    /** 等着收的字面量：前半行和长度 */
    let literal: { head: string; need: number } | null = null;
    let auth: string | null = null;
    const say = (s: string) => sock.writable && sock.write(`${s}\r\n`);

    const login = (tag: string, user: string, pass: string) => {
      const a = accounts.get(user.toLowerCase());
      if (!a || a.pass !== pass) {
        if (a) a.refused++;
        // 真的服务器有时会把收到的内容带回来
        return say(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials for ${user} ${pass}`);
      }
      a.logins++;
      me = a;
      say(`${tag} OK [CAPABILITY IMAP4rev1] LOGIN completed`);
    };

    const run = (line: string): unknown => {
      if (auth !== null) {
        const [, user = "", pass = ""] = Buffer.from(line, "base64").toString("utf8").split("\0");
        const tag = auth;
        auth = null;
        return login(tag, user, pass);
      }
      const [tag = "*", ...rest] = words(line);
      let cmd = (rest.shift() ?? "").toUpperCase();
      if (cmd === "UID") cmd = `UID ${(rest.shift() ?? "").toUpperCase()}`;
      const max = Math.max(0, ...(me?.mails.map((m) => m.uid) ?? []));
      if (cmd === "CAPABILITY") {
        say("* CAPABILITY IMAP4rev1 AUTH=PLAIN");
        return say(`${tag} OK done`);
      }
      if (cmd === "LOGIN") return login(tag, rest[0] ?? "", rest[1] ?? "");
      if (cmd === "AUTHENTICATE") {
        auth = tag;
        return rest[1] ? run(rest[1]) : say("+ ");
      }
      if (cmd === "LOGOUT") {
        say("* BYE");
        say(`${tag} OK done`);
        return sock.end();
      }
      if (cmd === "NOOP" || cmd === "ID" || cmd === "CLOSE" || cmd === "UNSELECT") return say(`${tag} OK done`);
      if (!me) return say(`${tag} NO please log in`);
      if (cmd === "LIST" || cmd === "LSUB") {
        if (rest[1] === "") say('* LIST (\\Noselect) "/" ""');
        else say(`* ${cmd} (\\HasNoChildren) "/" INBOX`);
        return say(`${tag} OK done`);
      }
      if (cmd === "SELECT" || cmd === "EXAMINE") {
        say(`* ${me.mails.length} EXISTS`);
        say("* 0 RECENT");
        say("* FLAGS (\\Seen)");
        say(`* OK [UIDVALIDITY ${me.uidValidity}] ok`);
        say(`* OK [UIDNEXT ${max + 1}] ok`);
        return say(`${tag} OK [${cmd === "EXAMINE" ? "READ-ONLY" : "READ-WRITE"}] done`);
      }
      if (cmd === "UID SEARCH") {
        me.searches.push(rest.join(" "));
        let hit = me.mails;
        for (let i = 0; i < rest.length; i++) {
          const w = rest[i]!.toUpperCase();
          const day = () => Date.parse(`${rest[++i]} 00:00:00 UTC`);
          if (w === "UID") {
            const set = rest[++i]!;
            hit = hit.filter((m) => inSet(set, m.uid, max));
          } else if (w === "SINCE") {
            const t = day();
            hit = hit.filter((m) => m.date.getTime() >= t);
          } else if (w === "BEFORE") {
            const t = day();
            hit = hit.filter((m) => m.date.getTime() < t);
          } else if (w === "HEADER") {
            const [name, value] = [rest[++i]!, rest[++i]!];
            const line = new RegExp(`^${name}: (.*)$`, "im");
            hit = hit.filter((m) => line.exec(m.raw)?.[1]?.includes(value));
          } else if (w === "UNSEEN") hit = hit.filter((m) => !m.seen);
          else if (w !== "ALL") return say(`${tag} BAD ${w}`);
        }
        say(`* SEARCH${hit.map((m) => ` ${m.uid}`).join("")}`);
        return say(`${tag} OK done`);
      }
      if (cmd === "UID FETCH") {
        const want = rest.slice(1).join(" ").toUpperCase();
        for (const [i, m] of me.mails.entries()) {
          if (!inSet(rest[0]!, m.uid, max)) continue;
          const body = /BODY(\.PEEK)?\[\]/.test(want);
          if (body && me.dropAtUid === m.uid) return sock.destroy();
          const parts = [`UID ${m.uid}`];
          if (want.includes("RFC822.SIZE")) parts.push(`RFC822.SIZE ${Buffer.byteLength(m.raw)}`);
          if (want.includes("FLAGS")) parts.push(`FLAGS (${m.seen ? "\\Seen" : ""})`);
          if (want.includes("INTERNALDATE")) parts.push(`INTERNALDATE ${quote(imapDate(m.date))}`);
          if (want.includes("ENVELOPE")) {
            const h = (n: string) => new RegExp(`^${n}: (.*)$`, "im").exec(m.raw)?.[1]?.trim() ?? "";
            parts.push(`ENVELOPE (${quote(m.date.toUTCString())} ${quote(h("Subject"))} NIL NIL NIL NIL NIL NIL NIL ${quote(h("Message-ID"))})`);
          }
          if (body) {
            me.fetched.push(m.uid);
            parts.push(`BODY[] {${Buffer.byteLength(m.raw)}}\r\n${m.raw}`);
          }
          say(`* ${i + 1} FETCH (${parts.join(" ")})`);
        }
        return say(`${tag} OK done`);
      }
      say(`${tag} BAD ${cmd}`);
    };

    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (literal) {
          if (buf.length < literal.need) return;
          literal.head += quote(buf.subarray(0, literal.need).toString("utf8"));
          buf = buf.subarray(literal.need);
        }
        const at = buf.indexOf("\r\n");
        if (at < 0) return;
        const line = (literal?.head ?? "") + buf.subarray(0, at).toString("utf8");
        literal = null;
        buf = buf.subarray(at + 2);
        const lit = /\{(\d+)(\+?)\}$/.exec(line);
        if (lit) {
          literal = { head: line.slice(0, lit.index), need: Number(lit[1]) };
          if (!lit[2]) say("+ go");
        } else run(line);
      }
    });
    sock.on("error", () => {});
    sock.on("close", () => sockets.delete(sock));
    say("* OK DEMO IMAP ready");
  });
  // 按 TCP 连接数：握手没成的也算来过
  server.on("connection", () => connections++);
  server.on("tlsClientError", () => {});
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));

  return {
    host: "127.0.0.1",
    port: (server.address() as AddressInfo).port,
    cert,
    pair,
    /** 连上来过几次（包括登录失败的） */
    connections: () => connections,
    add(user: string, pass: string): FakeAccount {
      const a: FakeAccount = { pass, uidValidity: 7, mails: [], dropAtUid: null, logins: 0, refused: 0, fetched: [], searches: [] };
      accounts.set(user.toLowerCase(), a);
      return a;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((ok) => server.close(ok));
    },
  };
}

/** 往账号里放一封信；UID 接着往下排。id 为 null = 这封信没有 Message-ID。 */
export function putMail(a: FakeAccount, m: { id: string | null; subject: string; from?: string; to?: string; body?: string; date?: Date; seen?: boolean }) {
  const date = m.date ?? new Date(Date.now() - 3_600_000);
  const raw = [
    ...(m.id ? [`Message-ID: <${m.id}@example.com>`] : []),
    `From: ${m.from ?? "news@example.com"}`,
    `To: ${m.to ?? "demo@example.com"}`,
    `Subject: ${m.subject}`,
    `Date: ${date.toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    (m.body ?? "Demo newsletter").replace(/\r?\n/g, "\r\n"),
    "",
  ].join("\r\n");
  const uid = Math.max(0, ...a.mails.map((x) => x.uid)) + 1;
  a.mails.push({ uid, date, seen: m.seen ?? false, raw });
  return uid;
}

/** 编造的亚马逊发货信。 */
export const shippedMail = (id: string | null, orderNo: string, item: string) => ({
  id,
  from: "shipment-tracking@amazon.de",
  subject: `Your Amazon.de order ${orderNo} has been dispatched`,
  body: `Order #${orderNo}\n${item}\nOrder Total: EUR 89,90`,
});
