/**
 * v3.15 「这封有用」：跟买货无关的信，看板没存正文，照编号回邮箱把那一封重读一遍。
 * 只读这一封，不改邮箱里的任何东西，也不动「读到哪了」。
 */
import type { ImapFlow } from "imapflow";
import { mailSourceOf } from "../../../shared/domain/mailSources.ts";
import { isReadyMailAccount, mailAccounts, type ReadyMailAccount } from "../appSettings.ts";
import { checkMailHostAllowed, connectMail, explainMailError, MAX_MAIL_BYTES, readMail, type ReadMail } from "./imapSync.ts";
import { mailBoxId } from "./config.ts";
import { mailAuthPause, mailLive } from "./liveState.ts";

export type FetchedMail = { ok: true; mail: ReadMail } | { ok: false; code: "gone" | "mailbox"; message: string };
type Wanted = { source: string; mailboxId: string | null; externalId: string; receivedAt: Date; subject: string | null };

const DAY = 86_400_000;
/** 按日期找时最多看几封的信封 */
const NEAR_MAX = 400;
const CHUNK = 50;
const OLD_ID = /^uid-\d+$/;

type Msg = { uid: number; size?: number; source?: Buffer; envelope?: { messageId?: string }; internalDate?: Date | string };
const plain = (id: string | undefined) => String(id ?? "").replace(/[<>\s]/g, "").slice(0, 256);

async function find(client: ImapFlow, want: Wanted): Promise<ReadMail | null> {
  const read = async (uids: number[]): Promise<ReadMail | null> => {
    for (const uid of uids) {
      for await (const raw of client.fetch([uid], { uid: true, size: true, envelope: true, source: true, internalDate: true }, { uid: true })) {
        const msg = raw as Msg;
        if ((msg.size ?? msg.source?.length ?? 0) > MAX_MAIL_BYTES) continue;
        const mail = await readMail(msg);
        // 很早的信记的是「uid-几」，只能对标题和时间
        const same = OLD_ID.test(want.externalId) ? mail.subject === (want.subject ?? "") && mail.sentAt?.getTime() === want.receivedAt.getTime() : mail.externalId === want.externalId;
        if (same) return mail;
      }
    }
    return null;
  };
  const search = async (q: Record<string, unknown>) => ((await client.search(q, { uid: true })) || []) as number[];
  const byContent = /^(?:nomid-|uid-)/.test(want.externalId);
  // 先按编号找。有的邮箱不支持按编号搜，搜不到再看那几天的信
  if (!byContent) {
    const hit = await read((await search({ header: { "message-id": want.externalId } }).catch(() => [])).slice(0, 5));
    if (hit) return hit;
  }
  const at = want.receivedAt.getTime();
  const near = (await search({ since: new Date(at - 2 * DAY), before: new Date(at + 3 * DAY) })).slice(-NEAR_MAX);
  const maybe: number[] = [];
  for (let i = 0; i < near.length; i += CHUNK) {
    for await (const raw of client.fetch(near.slice(i, i + CHUNK), { uid: true, envelope: true }, { uid: true })) {
      const id = (raw as Msg).envelope && plain((raw as Msg).envelope!.messageId);
      // 没给信封的、信封里没有编号的，要读了才知道
      if (id === undefined || (byContent ? !id : id === want.externalId)) maybe.push((raw as Msg).uid);
    }
  }
  return read(maybe);
}

export async function fetchMailAgain(want: Wanted): Promise<FetchedMail> {
  if (mailLive()) return { ok: false, code: "mailbox", message: "正在拉取邮件，等拉完再点" };
  const ready = mailAccounts().filter(isReadyMailAccount);
  const own = want.mailboxId ? ready.filter((a) => mailBoxId(a) === want.mailboxId) : ready.filter((a) => mailSourceOf(a.provider) === want.source);
  if (!own.length) return { ok: false, code: "mailbox", message: "收这封信的邮箱停用了或者删掉了，看板读不到它。您直接选是哪一单" };
  let trouble = "";
  for (const a of own as ReadyMailAccount[]) {
    const pause = mailAuthPause(a.id);
    if (pause) {
      trouble ||= "这个邮箱登录失败，自动拉取已经停了。先到「设置」里重新填授权码，或者直接选是哪一单";
      continue;
    }
    const allowed = await checkMailHostAllowed(a.host);
    if (!allowed.ok) {
      trouble ||= allowed.message;
      continue;
    }
    try {
      const client = await connectMail({ host: a.host, port: a.port, user: a.user, pass: a.authCode, timeoutMs: 20_000 });
      try {
        const lock = await client.getMailboxLock("INBOX", { readOnly: true });
        try {
          const mail = await find(client, want);
          if (mail) return { ok: true, mail };
        } finally {
          lock.release();
        }
      } finally {
        await client.logout().catch(() => {});
      }
    } catch (err) {
      trouble ||= explainMailError(err, a.authCode, a.user, a.host);
    }
  }
  return trouble ? { ok: false, code: "mailbox", message: trouble } : { ok: false, code: "gone", message: "邮箱的收件箱里找不到这封信了，可能删了或者挪到别的文件夹了。您直接选是哪一单" };
}
