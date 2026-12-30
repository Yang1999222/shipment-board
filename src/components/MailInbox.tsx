/**
 * 「收到的邮件」（v3.15.0，需求 §2.2.2）：每封信认没认出来、归到哪一单；能标记、写备注、改归属；没拉过的日子在最上面。
 * 跟买货无关的平时只写有几封，点开才列。能带着某一次拉的（run）、某一封信（id）打开（src/lib/mailNav.ts）。
 */
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import type { MailInboxQuery, MailRow } from "../../shared/contracts/mailInbox.ts";
import { MAIL_MARK_TEXT, MAIL_MARKS, MAIL_STATE_TEXT, MAIL_STATES } from "../../shared/domain/mailInbox.ts";
import { mailCount } from "../lib/mailApi.ts";
import { mailActions, type SenderOffer } from "../lib/mailActions.ts";
import { fetchMailCoverage, fetchMailInbox, MAIL_COVERAGE_KEY, mailInboxKey } from "../lib/mailInboxApi.ts";
import { runText, SENDER_RULE_TEXT } from "../lib/mailInboxView.ts";
import { takeMail } from "../lib/mailNav.ts";
import type { ApiOrder } from "../lib/ordersApi.ts";
import { useMailPull } from "../lib/useMailPull.ts";
import { HomeMailPullStatus } from "./HomeMailPull.tsx";
import { MailGaps } from "./mail/MailGaps.tsx";
import { MailItem } from "./mail/MailItem.tsx";
import { MailMoveDrawer } from "./mail/MailMoveDrawer.tsx";
import { MailTools } from "./mail/MailTools.tsx";
import type { Notify } from "./Toast.tsx";

const PAGE = 50;
const NONE: ReadonlySet<string> = new Set();
/** 跟买货无关的另外收着 */
const TABS = MAIL_STATES.filter((s) => s !== "other");
type Filter = Pick<MailInboxQuery, "run" | "id" | "state" | "mark" | "mailbox">;

/** 一页一页往前翻；换了条件，新的来之前先留着旧的 */
function useMails(ask: MailInboxQuery, enabled: boolean) {
  const q = useInfiniteQuery({
    queryKey: mailInboxKey(ask),
    queryFn: ({ pageParam }) => fetchMailInbox({ ...ask, after: pageParam }),
    initialPageParam: "",
    getNextPageParam: (last) => last.next,
    placeholderData: keepPreviousData,
    // 在待办里勾完的、后台新拉的，一回来就要看到
    staleTime: 0,
    enabled,
  });
  return { ...q, mails: enabled ? (q.data?.pages.flatMap((p) => p.mails) ?? []) : [] };
}
type Mails = ReturnType<typeof useMails>;

export function MailInbox({ apiOnline, orders, notify, onOpenOrder, onOpenReview, onChanged, onSynced, onOpenSettings }: {
  apiOnline: boolean;
  /** 「认错了」从这里面选 */
  orders: readonly ApiOrder[];
  notify: Notify;
  onOpenOrder: (orderId: string) => void;
  onOpenReview: (reviewId: string) => void;
  /** 改到了哪几单；待办、核实队列、这一页跟着重读 */
  onChanged: (orderIds: string[]) => Promise<unknown>;
  /** 补拉完了，整个看板跟着刷新 */
  onSynced: () => Promise<void>;
  /** 去设置里接邮箱、重新授权 */
  onOpenSettings: () => void;
}) {
  const [filter, setFilter] = useState<Filter>(takeMail);
  const [text, setText] = useState("");
  const q = useDeferredValue(text.trim());
  const [openOther, setOpenOther] = useState(false);
  const [picked, setPicked] = useState(NONE);
  const [working, setWorking] = useState(NONE);
  const [offer, setOffer] = useState<SenderOffer | null>(null);
  const [moving, setMoving] = useState<{ mail: MailRow; why?: string } | null>(null);

  const one = Boolean(filter.id);
  const ask: MailInboxQuery = one ? { id: filter.id } : { ...filter, q, limit: PAGE };
  const list = useMails(ask, apiOnline);
  // 按标记筛的时候，标过的里面跟买货无关的，服务端直接列在一起
  const aside = !one && !filter.state && !filter.mark;
  const other = useMails({ ...ask, state: "other" }, apiOnline && aside && openOther);
  const coverage = useQuery({ queryKey: MAIL_COVERAGE_KEY, queryFn: fetchMailCoverage, enabled: apiOnline });
  const pull = useMailPull({ enabled: apiOnline, remember: false, onSynced });

  const act = mailActions({
    notify,
    working: (ids, on) => setWorking((old) => new Set(on ? [...old, ...ids] : [...old].filter((id) => !ids.includes(id)))),
    changed: onChanged,
    offer: setOffer,
    pick: (mail, why) => setMoving({ mail, why }),
    openOrder: onOpenOrder,
    openReview: onOpenReview,
  });

  const barred = (list.error as { status?: number } | null)?.status === 403;
  if (!apiOnline || barred) return <p className="form-msg form-msg-error">{barred ? "收到的邮件只有管理员能看。" : "服务端离线，收到的邮件要连上服务端才能看。"}</p>;

  /** 换条件：勾着的、问到一半的都放下，免得标到看不见的信 */
  const set = (patch: Filter) => {
    setFilter((old) => ({ ...old, ...patch }));
    setPicked(NONE);
    setOffer(null);
  };
  const head = list.data?.pages[0];
  const shown = [...list.mails, ...other.mails];
  const chosen = shown.filter((m) => picked.has(m.ref.id));
  const busy = chosen.some((m) => working.has(m.ref.id));
  const toggle = (id: string) => setPicked((old) => new Set(old.has(id) ? [...old].filter((x) => x !== id) : [...old, id]));
  const narrowed = Boolean(q || filter.state || filter.mark || filter.run || filter.mailbox);
  // 问在那封信下面；信挪了地方（进出「跟买货无关」）、标了好几封的，问在最上面那一条里，免得看不见
  const asked = offer?.mails === 1 ? shown.find((m) => m.ref.id === offer.mailId) : undefined;
  const inRow = asked !== undefined && (asked.state === "other") === offer?.other;
  const askSender = offer ? <SenderAsk offer={offer} busy={working.has(offer.mailId)} onYes={() => void act.remember(offer)} onNo={() => setOffer(null)} /> : null;

  const rows = (mails: readonly MailRow[], label: string, stale: boolean) => (
    <ul className="mail-list" aria-label={label} data-stale={stale || undefined}>
      {mails.map((m) => (
        <MailItem key={m.ref.id} mail={m} picked={picked.has(m.ref.id)} busy={working.has(m.ref.id)} act={act} onPick={() => toggle(m.ref.id)} onMove={() => setMoving({ mail: m })} onOpenOrder={onOpenOrder} onOpenReview={onOpenReview}>
          {inRow && offer?.mailId === m.ref.id ? askSender : null}
        </MailItem>
      ))}
    </ul>
  );
  const others = other.mails.length || other.error ? (
    <section className="mail-body" aria-label="跟买货无关的信">
      {other.mails.length ? rows(other.mails, "跟买货无关的信", other.isPlaceholderData) : null}
      <Older list={other} />
    </section>
  ) : other.isLoading ? <p className="field-hint">正在读…</p> : null;

  return (
    <section className="trade-page" aria-label="收到的邮件">
      <header className="fwd-head">
        <div>
          <h1>收到的邮件</h1>
          <p>每封信认没认出来、归到哪一单。标记只记在看板里，不动邮箱里的信。</p>
        </div>
      </header>

      {one ? null : (
        <>
          {coverage.data ? <MailGaps boxes={coverage.data} mail={pull} /> : coverage.error ? <p className="form-msg form-msg-error" role="alert">没读到哪几天没拉过：{coverage.error.message}</p> : null}
          <HomeMailPullStatus mail={pull} onOpenSettings={onOpenSettings} onOpenMail={(target) => set({ state: undefined, mark: undefined, mailbox: undefined, ...target })} />

          <div className="wh-filters trade-filters mail-filters">
            <div className="wh-seg trade-tabs mail-states" role="group" aria-label="按认没认出来看">
              {[undefined, ...TABS].map((s) => {
                const n = head && (s ? head.counts[s] : mailCount(head.counts) - head.counts.other);
                return <button key={s ?? "all"} type="button" aria-pressed={filter.state === s} data-empty={n === 0 || undefined} onClick={() => set({ state: s })}>{s ? MAIL_STATE_TEXT[s] : "全部"}{n === undefined ? null : <small>{n}</small>}</button>;
              })}
            </div>
            <div className="wh-seg trade-tabs" role="group" aria-label="按标记看">
              {MAIL_MARKS.map((k) => <button key={k} type="button" aria-pressed={filter.mark === k} data-empty={head?.marks[k] === 0 || undefined} title={filter.mark === k ? "再点一下就不按标记看" : undefined} onClick={() => set({ mark: filter.mark === k ? undefined : k })}>{MAIL_MARK_TEXT[k]}{head ? <small>{head.marks[k]}</small> : null}</button>)}
            </div>
            {(head?.mailboxes.length ?? 0) > 1 ? (
              <select className="trade-search" aria-label="哪个邮箱收的" value={filter.mailbox ?? ""} onChange={(e) => set({ mailbox: e.target.value || undefined })}>
                <option value="">所有邮箱</option>
                {head!.mailboxes.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
              </select>
            ) : null}
            <input type="search" className="trade-search" aria-label="搜收到的邮件" placeholder="标题、发件人、单号" value={text} onChange={(e) => { setText(e.target.value); set({}); }} />
          </div>
        </>
      )}

      {one ? <p className="trade-preset">只看这一封<button type="button" className="od-link" onClick={() => set({ id: undefined })}>看全部的信</button></p> : null}
      {filter.run ? <p className="trade-preset">{head?.run ? runText(head.run) : head ? "这一次没有拉到新的信" : "只看这一次拉的"}<button type="button" className="od-link" onClick={() => set({ run: undefined })}>看全部的信</button></p> : null}

      <div className="mail-body">
        <MailTools mails={one ? [] : shown} chosen={chosen} busy={busy} act={act} onPick={(ids) => setPicked(new Set(ids))}>{inRow ? null : askSender}</MailTools>

        {aside && head?.counts.other ? (
          <button type="button" className="mail-other" aria-expanded={openOther} onClick={() => setOpenOther((v) => !v)}>跟买货无关的 {head.counts.other} 封<span>{openOther ? "收起" : "点开看"}</span></button>
        ) : null}
        {others}

        {list.mails.length ? rows(list.mails, "收到的信", list.isPlaceholderData) : list.isLoading ? <p className="field-hint">正在读收到的信…</p> : head && !other.mails.length ? (
          <p className="trade-empty">
            {one ? "没找到这封信，可能已经清掉了。" : aside && head.counts.other ? "没有跟买货有关的信。" : narrowed ? "没有符合的信。" : "还没有收到信。"}
            {one || narrowed || head.mailboxes.length ? null : <button type="button" className="od-link" onClick={onOpenSettings}>去接邮箱</button>}
          </p>
        ) : null}
        <Older list={list} />
      </div>

      {moving ? (
        <MailMoveDrawer key={moving.mail.ref.id} mail={moving.mail} why={moving.why} orders={orders} onMoved={(orderId, r) => void act.moved(moving.mail, orderId, r, Boolean(moving.why) && moving.mail.state !== "failed")} onOpenOrder={onOpenOrder} onClose={() => setMoving(null)} />
      ) : null}
    </section>
  );
}

/** 往前翻；没读到的写在按钮旁边，再点就是再试 */
function Older({ list }: { list: Mails }) {
  return (
    <>
      {list.error ? <p className="form-msg form-msg-error" role="alert">{list.error.message}{list.isFetchNextPageError ? null : <button type="button" className="od-link" onClick={() => void list.refetch()}>再读一次</button>}</p> : null}
      {list.hasNextPage ? <button type="button" className="btn-secondary mail-older" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{list.isFetchingNextPage ? "正在读…" : "再看更早的"}</button> : null}
    </>
  );
}

/** 「以后这个发件人都这样」：点了才记 */
function SenderAsk({ offer, busy, onYes, onNo }: { offer: SenderOffer; busy: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <p className="mail-ask" role="status">
      <span>以后 <b>{offer.address}</b> 的信都当「{SENDER_RULE_TEXT[offer.rule]}」？</span>
      <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={onYes}>{busy ? "正在记…" : "以后这个发件人都这样"}</button>
      <button type="button" className="od-link" onClick={onNo}>不用</button>
    </p>
  );
}
