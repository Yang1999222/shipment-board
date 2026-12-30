/** v3.15 「收到的邮件」：GET /api/mail/inbox、/coverage、/senders，和信上那几个动作的收发格式。只有管理员能用。 */
import type { MailRef } from "./mailRef.ts";

/** known 已识别 · review 等你核实 · missed 没认出来 · payment 付款通知 · failed 没读成功 · other 跟买货无关 */
export type MailState = "known" | "review" | "missed" | "payment" | "failed" | "other";
/** todo 要处理 · done 已处理 · useless 没用 */
export type MailMark = "todo" | "done" | "useless";

export type MailRow = {
  /** 「看原信」「去邮箱找」用它（components/MailLinks.tsx） */
  ref: MailRef;
  state: MailState;
  /** 为什么是这样，一句话，直接给人看 */
  why: string;
  /** 归到哪几单。gone = 那一单已经删了，不能点 */
  orders: { id: string; name: string; no: string | null; gone?: true }[];
  /** 还在核实队列里等着的那一条 */
  reviewId: string | null;
  mark: MailMark | null;
  note: string;
  /** 哪个邮箱收的（打码的地址）；以前拉的只知道是哪家，写「QQ 邮箱」这样；手动粘贴的写「手动粘贴」 */
  mailbox: string;
  /** 满 90 天、标题和发件人已经清掉 */
  cleared: boolean;
  /** 人改过归属 */
  moved: boolean;
  /** 能不能点「这封有用」「认错了」 */
  can: { useful: boolean; move: boolean };
  /** 能记住的发件地址；一封信写了几个发件人、或没写的是 null */
  address: string | null;
  /** 这个地址记过的规则 */
  rule: "useful" | "useless" | null;
};

export type MailInbox = {
  ok: true;
  mails: MailRow[];
  /** 下一页从哪接着要，没有了是 null */
  next: string | null;
  /** 各种状态有几封：按现在选的「哪一次、哪个邮箱、搜什么」数，不受状态和标记影响 */
  counts: Record<MailState, number>;
  marks: Record<MailMark, number>;
  /** 只看某一次拉的时才有 */
  run: { id: string; at: string; total: number } | null;
  /** 能按哪个邮箱筛 */
  mailboxes: { id: string; label: string }[];
};

/** GET /api/mail/inbox 的参数。state 不给 = 除了 other 全列；run 给 "last" = 最近拉进新信的那一次 */
/** 带 id：只要这一封，不管哪种状态，别的条件都不看；找不到 mails 是空的 */
export type MailInboxQuery = { id?: string; state?: MailState; mark?: MailMark; run?: string; mailbox?: string; q?: string; after?: string; limit?: number };

/** GET /api/mail/coverage：最近 90 天（不含今天）里，每个启用的邮箱哪几天没拉过、哪几天说不准。日期是北京日期，两头都算。 */
export type MailCoverage = {
  ok: true;
  mailboxes: { id: string; label: string; gaps: DayRange[]; unsure: DayRange[] }[];
};
export type DayRange = { from: string; to: string; days: number };

/** POST /api/mail/marks。mark 不给 = 只改备注；null = 去掉标记 */
export type MailMarkInput = { ids: string[]; mark?: MailMark | null; note?: string };
/** 撤销时原样交回 POST /api/mail/marks/undo */
export type MailMarkUndo = { before: { id: string; mark: MailMark | null; note: string }[]; reviews: string[] };
export type MailMarkDone = { ok: true; said: string; undo: MailMarkUndo };

/** POST /api/mail/sources/:id/useful「这封有用」 */
export type MailUseful =
  | { ok: true; said: string; state: MailState; orderId: string | null; reviewId: string | null }
  /** gone = 邮箱里也找不到这封了，让人选是哪一单，再走 move；mailbox = 邮箱现在登不上、停用了 */
  | { ok: false; code: "gone" | "mailbox" | "bad"; message: string };

/** POST /api/mail/sources/:id/move { orderId }「认错了」改归属 */
export type MailMoved = {
  ok: true;
  said: string;
  /** 原来那几张被这封信改过什么。sure=false：以前没记全，lines 可能不全或是空的 */
  left: { orderId: string; name: string; lines: string[]; sure: boolean }[];
};

/** GET /api/mail/senders；POST { mailId, rule } 记住；DELETE { address } 取消 */
export type MailSenderRule = { address: string; rule: "useful" | "useless"; at: string };
export type MailSenders = { ok: true; senders: MailSenderRule[] };

/** 做不成时都是这样，message 直接给人看 */
export type MailRefused = { ok: false; message: string };
