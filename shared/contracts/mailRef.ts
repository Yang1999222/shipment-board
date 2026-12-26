/** v3.9 看板里提到的一封信：够认出它、打开它，不带正文。帮手拿不到（接口不放行），也别放进帮手能看的接口里：标题里可能写着金额。 */
export type MailRef = {
  id: string;
  subject: string;
  /** 发件人原样，如 `DEMO Shop <no-reply@shop.example>`；很早的信没存，是 null */
  sender: string | null;
  /** 收信时间（ISO） */
  at: string;
  /** 看板里存没存正文；没存的不能「看原信」 */
  hasText: boolean;
  /** 能去哪几家的网页版找（shared/mailProviders.ts 的 id）。分得出从哪家来的就一家，分不出是设置里接了的几家；空的只能在看板里看 */
  boxes: string[];
  /** 信自己的编号，Gmail 用它跳到那一封；没有是 null */
  messageId: string | null;
  /** 按订单查时才有：这一单就是这封信建的 */
  made?: true;
  /** 按订单查时才有：处理时没归到这一单，但标题或正文里写着它的订单号、运单号 */
  named?: true;
};
/** orders 里每单新信在前 */
export type MailRefs = { ok: true; mails: Record<string, MailRef>; orders: Record<string, MailRef[]> };
