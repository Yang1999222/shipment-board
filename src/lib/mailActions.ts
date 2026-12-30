/** 「收到的邮件」里点的每一下（v3.15.0）：成了说一句、跟着刷新，没成把原因说出来。页面只管画。 */
import type { MailMarkInput, MailMoved, MailRow, MailSenderRule } from "../../shared/contracts/mailInbox.ts";
import { undoToast, type Notify } from "../components/Toast.tsx";
import { forgetMailSender, markMails, readMailAgain, rememberMailSender, undoMailMarks } from "./mailInboxApi.ts";
import { leftToCheck, senderToRemember } from "./mailInboxView.ts";

type Rule = MailSenderRule["rule"];
/** 「以后这个发件人都这样」：点了才记。before = 本来记着的，撤销时改回去；mails = 刚才标了几封；other = 点的时候在「跟买货无关」里 */
export type SenderOffer = { mailId: string; address: string; rule: Rule; before: Rule | null; mails: number; other: boolean };

export type MailDeps = {
  notify: Notify;
  /** 正在做的那几封，做完之前按钮点不了 */
  working: (ids: readonly string[], on: boolean) => void;
  /** 改到了哪几单；待办、核实队列、这一页也跟着重读 */
  changed: (orderIds: string[]) => Promise<unknown>;
  offer: (offer: SenderOffer | null) => void;
  /** 邮箱里没有这封了、或者登不上邮箱，让人直接选订单 */
  pick: (mail: MailRow, why: string) => void;
  openOrder: (orderId: string) => void;
  openReview: (reviewId: string) => void;
};

function offerFor(mails: readonly MailRow[], rule: Rule): SenderOffer | null {
  const address = senderToRemember(mails, rule);
  return address ? { mailId: mails[0]!.ref.id, address, rule, before: mails[0]!.rule, mails: mails.length, other: mails[0]!.state === "other" } : null;
}

export function mailActions(d: MailDeps) {
  /** 返回做没做成 */
  async function run(ids: readonly string[], work: () => Promise<void | false>): Promise<boolean> {
    d.working(ids, true);
    try {
      return (await work()) !== false;
    } catch (e) {
      d.notify((e as Error).message, "error");
      return false;
    } finally {
      d.working(ids, false);
    }
  }
  // 事情已经做成了：刷新没成不算没成
  const refresh = (orderIds: string[] = []) => d.changed(orderIds).catch(() => {});

  return {
    mark(mails: readonly MailRow[], change: Omit<MailMarkInput, "ids">) {
      const ids = mails.map((m) => m.ref.id);
      return run(ids, async () => {
        const r = await markMails({ ids, ...change });
        const undo = () => run(ids, async () => {
          const { said } = await undoMailMarks(r.undo);
          d.offer(null);
          d.notify(said);
          await refresh();
        });
        d.notify(r.said, undefined, ...undoToast(() => void undo()));
        d.offer(change.mark === "useless" ? offerFor(mails, "useless") : null);
        await refresh();
      });
    },

    readAgain(mail: MailRow) {
      return run([mail.ref.id], async () => {
        const r = await readMailAgain(mail.ref.id);
        if (!r.ok) {
          const pick = () => d.pick(mail, r.message);
          if (r.code === "bad") {
            d.notify(r.message, "error", { label: "直接选是哪一单", run: pick }, { durationMs: 10_000 });
            // 可能刚在别处处理过了：把现在的样子读回来
            await refresh();
          } else pick();
          return false;
        }
        const { reviewId, orderId } = r;
        const go = reviewId ? { label: "去核实", run: () => d.openReview(reviewId) } : orderId ? { label: "看这一单", run: () => d.openOrder(orderId) } : undefined;
        d.notify(r.said, undefined, go, go && { durationMs: 10_000 });
        // 没读成功的只是再试一次，不是说这个发件人的信都有用
        d.offer(mail.state === "failed" ? null : offerFor([mail], "useful"));
        await refresh(orderId ? [orderId] : []);
      });
    },

    remember(offer: SenderOffer) {
      const { mailId, address, rule, before } = offer;
      return run([mailId], async () => {
        const { said } = await rememberMailSender(mailId, rule).catch((e: Error & { status?: number }) => {
          // 说了不能记（这个地址也发买货的信、信已经不在了）：再点还是一样，不留着问
          if (e.status === 409 || e.status === 404) d.offer(null);
          throw e;
        });
        const undo = () => run([mailId], async () => {
          const back = await (before ? rememberMailSender(mailId, before) : forgetMailSender(address));
          d.notify(back.said);
          await refresh();
        });
        d.offer(null);
        d.notify(`${said}。在「设置 → 数据接入」里能取消`, undefined, ...undoToast(() => void undo()));
        await refresh();
      });
    },

    /** 「认错了」已经归过去了。原来那单要人看一眼的，写在抽屉里，这时不再弹提示。useful = 从「这封有用」来的 */
    async moved(mail: MailRow, orderId: string, r: MailMoved, useful = false) {
      if (!leftToCheck(r.left)) d.notify(r.left.length ? `${r.said}。原来那一单当时没被它改过，不用管` : r.said);
      d.offer(useful ? offerFor([mail], "useful") : null);
      await refresh([orderId, ...r.left.map((l) => l.orderId)]);
    },
  };
}
export type MailActions = ReturnType<typeof mailActions>;
