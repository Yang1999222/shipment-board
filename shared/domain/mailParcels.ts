/**
 * 发货信里写着这个包裹装了哪几样：照它分「哪件在哪个包裹」（v3.11.0）。
 *
 * 只在说得清时分：
 * - 看发货、派送、签收信，按商家发货的单号认包裹。同一个包裹的几封取最多的，不同包裹的相加；先来后到不影响结果。
 * - 名字对不上、有几行都像、几封加起来比买的还多的，那几样不分，别的照分。单里只有一样的，信里写的只能是它，名字不一样也认。
 * - 有一个包裹看不出装了什么，剩下的又只有一件：包裹不会是空的，就是它。剩两件以上的不猜，可能还有一个没发。
 * - 东西都分完了，却还有一个写着单号的包裹是空的：前后矛盾，一样都不分。
 */
import { countLines } from "./mailCounts.ts";
import { germanKind } from "./mailGerman.ts";
import { isReturnMail, orderLinesFromMails, sameItem, type MailLine } from "./mailItems.ts";
import { subjectFrame } from "./mailSubject.ts";
import { calmSubject } from "./mailText.ts";
import { nameKey, type Folded, type RepeatRow } from "./stock.ts";

const SENT = /已发货|已發貨|已寄出|配送途中|配送中|派送|已送达|已送達|已签收|已簽收|発送|出荷|配達|お届け|\bshipped\b|\bdispatched\b|\bon (?:its|the) way\b|out for delivery|\bdelivered\b|\barriv(?:ing|ed)\b|versandt|verschickt|versendet|unterwegs|zustellung|zugestellt|geliefert/i;
/** 还没发、没送成、改了日子、催评价这类：不一定是说这个包裹里装了什么 */
const NOT_SENT = /未|尚|待发货|即将|无法|失败|延误|延迟|延遲|予定|遅|できません|\bnot\b|\bwill be\b|unable|could ?n[o'’]t|attempt|delay|later than|problem|issue|feedback|review|\brat(?:e|ing)\b|how was|invoice|nicht|verzöger|verspät|bewert|rechnung/i;

/** 发货、派送、签收信。只看标题，商品名里的字不算。退货、取消、下单确认另有人认（mailItems.ts）。 */
export function isParcelMail(subject: string | null | undefined): boolean {
  const german = germanKind(subject);
  if (german) return german === "shipped" || german === "out" || german === "delivered" || german === "pickup";
  const frame = subjectFrame(calmSubject(subject));
  return SENT.test(frame) && !NOT_SENT.test(frame);
}

const DELIVERED = /已送[达達]|已[签簽]收|配達済み|配達完了|お届け済み/;
/** 到了取件点、便利店，还要人去取 */
const TO_COLLECT = /取件|取[货貨]|自提|驿站|代收|便利店|受け?取|コンビニ|営業所|ロッカー/;
/** 整段粘贴进来、挤成一行的：进度条和订单页也在「标题」里，说的不是送到了 */
const PASTED = /已[发發][货貨]|派件|派送|[将將]于|预计|発送済み|配達中|注文日|下单日期/;
/**
 * 说「送到了」的信。只看标题里商品名以外的字：中文信的正文总有一条「已发货、正在派件、已送达」的进度条。退货送到了的不算。
 * 送到转运仓的信也是这样写，所以只当成最新动态；到没到手看轨迹，不看它。
 */
export function isDeliveredMail(subject: string | null | undefined): boolean {
  const german = germanKind(subject);
  if (german) return german === "delivered";
  const frame = subjectFrame(calmSubject(subject));
  return DELIVERED.test(frame) && !NOT_SENT.test(frame) && !TO_COLLECT.test(frame) && !PASTED.test(frame) && !isReturnMail(subject);
}

const JUST_SENT = /已发货|已發貨|已寄出|発送|出荷|\bshipped\b|\bdispatched\b|versandt|verschickt|versendet|abgeschickt|versandbestätigung|übergeben/i;
/** 刚发出时的那封。派送、签收信来得晚，看不出是哪天发的；德文的先看是哪种信：「versandt … und kommt heute an」是派送那天的。 */
export function isShippedMail(subject: string | null | undefined): boolean {
  const german = germanKind(subject);
  return (german ? german === "shipped" : isParcelMail(subject)) && JUST_SENT.test(subjectFrame(calmSubject(subject)));
}

/** no：商家发货的那个单号，统一写法；空的 = 还没有单号 */
export type MailBox = { id: string; no: string };
/** 一封信说的包裹和里面的商品；没写清装了什么的信不用传 */
export type BoxMail = { no: string; items: MailLine[] };
/** rest：信里没写，剩下的只可能在它那里 */
export type MailShare = { itemId: string; packageId: string; quantity: number; rest?: true };

type Row = Folded<RepeatRow>;
type Known = {
  /** 上次照信分的。人改过商品名，信里的名字对不上了，那几样照上次的留着 */
  was?: readonly MailShare[];
  /** 这一行动过的件（上架、卖过、单独记过费用）有多少在这个包裹里：分开买的几行谁进哪个包裹，先顾着它们不动 */
  held?: (row: Row, packageId: string) => number;
  /** 一单拆成几张记的：信里写的可能是另一张的，名字对不上就不能当成这一张的 */
  apart?: boolean;
};

type Want = { box: string; quantity: number };

const sum = (list: readonly { quantity: number }[]) => list.reduce((n, x) => n + x.quantity, 0);
/** 几行的价或 SKU 不一样：信里只写名字的话，不知道说的是哪一行 */
const mixed = (rows: readonly Row[]) => new Set(rows.map((r) => r.sku ?? "")).size > 1 || new Set(rows.flatMap((r) => (r.unitPrice == null ? [] : [Number(r.unitPrice)]))).size > 1;

/** 信里这一样说的是单里哪几行；说不准的 hit 是空的，like 是像它的那几行。 */
function pinned(live: readonly Row[], hits: ReadonlyMap<MailLine, { row: Row; rows: Row[] } | null>, l: MailLine) {
  const hit = hits.get(l);
  const like = live.filter((r) => sameItem(r.name, l.name) || (hit && nameKey(r.name) === nameKey(hit.row.name)));
  const others = hit ? like.filter((r) => !hit.rows.includes(r) && nameKey(r.name) === nameKey(hit.row.name)) : [];
  // 同名的另一行是别的价：信里要写了价、只有这一行对得上，才知道说的是它
  const priced = l.unitPrice != null && hit?.rows.some((r) => Number(r.unitPrice) === l.unitPrice) && others.every((r) => r.unitPrice != null && Number(r.unitPrice) !== l.unitPrice);
  return { hit: hit && (!others.length || priced) ? hit : null, like };
}

/** `own`：这一单的商品行，foldRepeats 之后的；`sizes`：每一行本来记了几件；`boxes`：没取消的包裹，单号不重复。 */
export function parcelShares(own: readonly Row[], sizes: ReadonlyMap<string, number>, boxes: readonly MailBox[], mails: readonly BoxMail[], { was = [], held = () => 0, apart = false }: Known = {}): MailShare[] {
  const live = own.filter((r) => !r.cancelled && r.quantity > 0).sort((a, b) => (a.id < b.id ? -1 : 1));
  // 先排好再看：几封信写的价不一样时，先看哪封结果会不同
  const letters = mails.map((m) => ({ m, text: JSON.stringify(m) })).sort((a, b) => (a.text < b.text ? -1 : 1)).map((x) => x.m);
  const order = [...boxes].sort((a, b) => (`${a.no}|${a.id}` < `${b.no}|${b.id}` ? -1 : 1));
  const numbered = order.filter((b) => b.no);
  /** 信里说的是哪几行，每个包裹各要几件 */
  const asks = new Map<string, { rows: Row[]; want: Want[] }>();
  const askOf = new Map<Row, string>();
  /** 说不清的几行 */
  const doubt = new Set<Row>();
  const sole = live.length === 1 && !apart ? live[0]! : null;
  /** 每封信写的都对得上 */
  let clear = true;
  const unsure = (rows: readonly Row[]) => {
    clear = false;
    for (const r of rows) doubt.add(r);
  };

  for (const box of numbered) {
    const lines = orderLinesFromMails(letters.filter((m) => m.no === box.no).map((m) => ({ confirmed: false, trackingNo: m.no, items: m.items })));
    const hits = countLines(live, lines, false);
    for (const l of lines) {
      const { hit, like } = sole ? { hit: { rows: [sole] }, like: [sole] } : pinned(live, hits, l);
      if (!hit) {
        unsure(like);
        continue;
      }
      const key = hit.rows.map((r) => r.id).sort().join("|");
      if (hit.rows.some((r) => (askOf.get(r) ?? key) !== key)) unsure(like);
      for (const r of hit.rows) askOf.set(r, key);
      const ask = asks.get(key) ?? { rows: hit.rows, want: [] };
      ask.want.push({ box: box.id, quantity: l.quantity });
      asks.set(key, ask);
    }
  }

  const out: MailShare[] = [];
  const left = new Map(live.map((r) => [r, r.quantity]));
  const put = (r: Row, packageId: string, quantity: number, rest = false) => {
    // 并在一起的几行，记在件数最多的那行上：不会记得比那一行的件数还多
    const itemId = [r.id, ...r.repeats].sort((a, b) => (sizes.get(b) ?? 0) - (sizes.get(a) ?? 0) || (a < b ? -1 : 1))[0]!;
    const had = out.find((s) => s.itemId === itemId && s.packageId === packageId);
    if (had) had.quantity += quantity;
    else out.push({ itemId, packageId, quantity, ...(rest ? { rest } : {}) });
    left.set(r, left.get(r)! - quantity);
  };
  for (const { rows, want } of asks.values()) {
    if (sum(want) > sum(rows) || mixed(rows)) unsure(rows);
    if (rows.some((r) => doubt.has(r))) continue;
    for (const { box, quantity } of want) {
      const away = (r: Row) => want.reduce((n, w) => n + (w.box === box ? 0 : held(r, w.box)), 0);
      const by = rows.length < 2 ? rows : [...rows].sort((a, b) => held(b, box) - held(a, box) || away(a) - away(b) || (a.id < b.id ? -1 : 1));
      let need = quantity;
      for (const r of by) {
        const n = Math.min(need, left.get(r)!);
        if (n > 0) put(r, box, n);
        need -= n;
      }
    }
  }
  for (const r of live) {
    if (askOf.has(r) || doubt.has(r)) continue;
    for (const s of was) {
      const n = Math.min(s.quantity, left.get(r)!);
      if (n > 0 && [r.id, ...r.repeats].includes(s.itemId) && order.some((b) => b.id === s.packageId)) put(r, s.packageId, n);
    }
  }

  const empty = numbered.filter((b) => !out.some((s) => s.packageId === b.id));
  const rest = live.filter((r) => left.get(r)! > 0);
  if (!rest.length && empty.length) return [];
  if (clear && empty.length === 1 && rest.length === 1 && left.get(rest[0]!) === 1) put(rest[0]!, empty[0]!.id, 1, true);
  return out;
}

/**
 * 还没有单号的包裹，最像的在前。fits：信里的承运商和它的不冲突。has：这几行在它里面分了几件。
 * marks：人在上面另外记的（运费、走不走转运……），几个都记得一样，才当成一样的。
 * swap：写着别的快递，可和前面填反了的哪几个对调一下就不冲突（server/services/orders/carrierSwap.ts），这时 fits 也算对得上。
 */
export type EmptyBox = { id: string; fits: boolean; has: (rows: readonly Row[]) => number; marks: string; swap?: readonly string[] };
type Seat = { id?: string; unsure: boolean; /** 先和这个包裹对调快递，再填 */ swap?: string };

/**
 * 发货信带来一个新单号，填进哪个还没有单号的包裹；没有合适的就是空的，照旧另建。
 * - 只有一个空的：就是它。信里写的几样都认得、却没有一样分在它里面的，不是它。
 * - 有几个空的：信里写的每一样都在它里面才算。件数正好的先选；装得下的只有一个也算，有几个就不猜。
 *   装的一模一样的几个，人在上面记的也一样，填哪个都对，选先建的；记的不一样就不猜：填错了，两个包裹的运费就对调了。
 */
export function emptyBoxFor(own: readonly Row[], empties: readonly EmptyBox[], items: readonly MailLine[]): string | undefined {
  const live = own.filter((r) => !r.cancelled && r.quantity > 0);
  const lines = orderLinesFromMails([{ confirmed: false, items: [...items] }]);
  const hits = countLines(live, lines, false);
  const said = lines.map((l) => ({ rows: pinned(live, hits, l).hit?.rows, quantity: l.quantity }));
  const known = said.length > 0 && said.every((x) => x.rows);
  const inside = (b: EmptyBox, x: (typeof said)[number]) => b.has(x.rows ?? []);
  if (empties.length === 1) {
    const only = empties[0]!;
    return only.fits && !(known && only.has(live) > 0 && said.every((x) => !inside(only, x))) ? only.id : undefined;
  }
  if (!known) return undefined;
  const holds = empties.filter((b) => b.fits && b.has(live) >= sum(said) && said.every((x) => inside(b, x) >= x.quantity));
  const exact = holds.filter((b) => b.has(live) === sum(said));
  const alike = exact.every((b) => b.marks === exact[0]!.marks);
  return (exact.length ? alike : holds.length === 1) ? (exact[0] ?? holds[0])!.id : undefined;
}

/**
 * 带单号的信来了，几个在等单号的填哪个（v3.14.0）。自动收进来的、核实队列里人归的，都照这一条。
 * - 都还空着、人在上面记的也一样：填哪个都一样，选第一个。`taken`：别的信说过是哪个的，不算空着。
 * - 不然看信里写的商品（emptyBoxFor）。
 * - 几个都可能是、分不出来的，不填（unsure）：填错了，以后的签收、运费就算到别的商品上。
 * - 哪个都不可能是的，两样都没有：是另外一个包裹。
 * - 要先对调快递才对得上的，只有一种换法才换（swap）；不止一种的也是说不准。
 */
export function seatFor(own: readonly Row[], empties: readonly EmptyBox[], items: readonly MailLine[], taken: ReadonlySet<string> = new Set()): Seat {
  const could = empties.filter((b) => emptyBoxFor(own, [b], items));
  const alike = could.every((b) => !b.has(own) && !taken.has(b.id) && b.marks === could[0]!.marks);
  const id = alike ? could[0]?.id : emptyBoxFor(own, empties.filter((b) => b.fits), items);
  return onlySwap({ id, unsure: !id && could.length > 0 }, empties);
}

/** 选中的那个要先对调快递：这几个空包裹里一共只有一种换法，才算选中。 */
export function onlySwap(pick: Seat, empties: readonly EmptyBox[]): Seat {
  if (!empties.find((b) => b.id === pick.id)?.swap) return pick;
  const ways = empties.flatMap((b) => b.swap ?? []);
  return ways.length === 1 ? { ...pick, swap: ways[0] } : { unsure: true };
}
