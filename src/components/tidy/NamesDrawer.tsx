/** 统一写法：同一个平台、承运商存成了几种写法的，列出来看过再一起改；「邮件导入」这种不是平台的，挑一个平台。 */
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { NameChange, NameConflict, UnknownPlatform } from "../../../shared/contracts/tidyNames.ts";
import { AMAZON_SITE_LIST } from "../../../shared/domain/amazonSite.ts";
import { isPlaceholderPlatform } from "../../../shared/domain/names.ts";
import { cleanOrderNo } from "../../../shared/domain/orderNo.ts";
import { applyTidyNames, fetchTidyNames, TIDY_NAMES_KEY } from "../../lib/tidyNamesApi.ts";
import { Drawer } from "../stock/parts.tsx";

const OTHER = "other";
/** choice：空 = 先不改；OTHER = 自己填 */
type Pick = { choice: string; text: string };

export function NamesDrawer({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const q = useQuery({ queryKey: TIDY_NAMES_KEY, queryFn: fetchTidyNames, refetchOnMount: "always" });
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const listRef = useRef<HTMLUListElement>(null);
  const changes = q.data?.changes ?? [];
  const names = changes.filter((c) => c.kind !== "orderNo");
  const orderNos = changes.filter((c) => c.kind === "orderNo");
  const unknown = q.data?.unknown ?? [];
  const conflicts = q.data?.conflicts ?? [];
  const pickOf = (u: UnknownPlatform): Pick => picks[u.orderId] ?? { choice: u.suggest ?? "", text: "" };
  const nameOf = (u: UnknownPlatform) => {
    const p = pickOf(u);
    return p.choice === OTHER ? p.text.trim() : p.choice;
  };
  const wrong = (u: UnknownPlatform) => pickOf(u).choice === OTHER && (!nameOf(u) || isPlaceholderPlatform(nameOf(u)));
  const picked = unknown.filter(nameOf);
  const nothing = q.data && !changes.length && !unknown.length && !conflicts.length;

  const save = async () => {
    setError("");
    const bad = unknown.find(wrong);
    if (bad) {
      setChecked(true);
      setError("有一单选了「自己填」但还没填好平台名");
      listRef.current?.querySelector<HTMLInputElement>(`input[data-order="${bad.orderId}"]`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const r = await applyTidyNames(Object.fromEntries(picked.map((u) => [u.orderId, nameOf(u)])));
      const done = [r.orders ? `${r.orders} 单` : "", r.packages ? `${r.packages} 个包裹` : ""].filter(Boolean).join("、");
      onDone([done ? `已统一 ${done}的写法` : "已经是统一的写法，没有要改的", r.priced ? `从邮件里补上 ${r.priced} 单的价格` : "", r.skipped.length ? `${r.skipped.length} 单和别的单重复，没动，先合并` : ""].filter(Boolean).join("；"));
    } catch (e) {
      setError(`${(e as Error).message}。什么都没改，可以再试一次。`.replace("。。", "。"));
      setBusy(false);
    }
  };

  return (
    <Drawer
      title="统一写法"
      sub={q.data && !nothing ? <span>同一个平台、承运商存成了几种写法，看过再一起改。只改写法，已有的金额和物流不动；平台改对后，空着的价格会从邮件里补。</span> : undefined}
      onClose={onClose}
      busy={busy}
      foot={nothing ? undefined : <>
        {error ? <p className="form-msg form-msg-error sell-error" role="alert">{error}</p> : null}
        <p className="trade-foot-sum">
          <span>{[changes.length ? `${changes.length} 种写法` : "", picked.length ? `${picked.length} 单选了平台` : ""].filter(Boolean).join("，") || "没有要改的"}</span>
          {unknown.length > picked.length ? <small>{unknown.length - picked.length} 单先不改，下次还能选</small> : null}
        </p>
        <button type="button" className="btn-primary" disabled={busy || !(changes.length || picked.length)} onClick={() => void save()}>{busy ? "正在改…" : "确认修改"}</button>
      </>}
    >
      <div className="trade-form">
        {q.error ? <p className="form-msg form-msg-error" role="alert">{(q.error as Error).message}</p> : null}
        {q.isLoading ? <p className="field-hint">正在看有哪些写法…</p> : null}
        {nothing ? <p className="trade-empty">写法都是统一的，没有要改的。</p> : null}
        {names.length ? (
          <section className="tidy-part" aria-label="要改的写法">
            <h3>平台和承运商</h3>
            <ul className="trade-picked">{names.map((c) => <ChangeRow key={`${c.kind} ${c.from}`} change={c} />)}</ul>
          </section>
        ) : null}
        {orderNos.length ? (
          <details className="tidy-part">
            <summary>订单号去掉多余的字和空格，{orderNos.length} 单</summary>
            <ul className="trade-picked">{orderNos.map((c) => <ChangeRow key={c.from} change={c} />)}</ul>
          </details>
        ) : null}
        {unknown.length ? (
          <section className="tidy-part" aria-label="还不知道平台的订单">
            <h3>还不知道是哪个平台，{unknown.length} 单</h3>
            <p className="od-muted">「邮件导入」「本地录入」不是平台。订单号看得出是亚马逊哪个站的已经选好，看一下对不对；看不出的要你选。</p>
            <ul ref={listRef} className="trade-picked" onInput={() => error && setError("")}>
              {unknown.map((u) => (
                <UnknownRow key={u.orderId} order={u} pick={pickOf(u)} wrong={checked && wrong(u)} busy={busy} onPick={(p) => setPicks((all) => ({ ...all, [u.orderId]: p }))} />
              ))}
            </ul>
          </section>
        ) : null}
        {conflicts.length ? (
          <section className="tidy-part" aria-label="重复的订单">
            <h3>和别的单重复，{conflicts.length} 单</h3>
            <p className="od-muted">改完会和另一单变成同一个订单号，这几单这次不改。先到主界面「数据整理 → 去合并」看一眼：是同一单就合并，不是就点「不是重复的」，再回来改。</p>
            <ul className="trade-picked">{conflicts.map((c) => <ConflictRow key={c.orderId} order={c} />)}</ul>
          </section>
        ) : null}
      </div>
    </Drawer>
  );
}

function ChangeRow({ change: c }: { change: NameChange }) {
  return (
    <li className="tidy-row">
      <span><strong>把「<bdi>{c.from}</bdi>」{c.to ? <>改成「<bdi>{c.to}</bdi>」</> : "清空"}</strong>{c.to && c.from.replace(/\p{Cf}/gu, "") === c.to ? <small>原来夹着看不见的字符</small> : null}</span>
      <small>{c.count} {c.kind === "carrier" ? "个包裹" : "单"}</small>
    </li>
  );
}

function UnknownRow({ order: u, pick, wrong, busy, onPick }: { order: UnknownPlatform; pick: Pick; wrong: boolean; busy: boolean; onPick: (p: Pick) => void }) {
  return (
    <li className="tidy-row">
      <span>
        <strong>{u.name}</strong>
        <small><bdi>{cleanOrderNo(u.orderNo) || "没有订单号"}</bdi> · 现在写的是「{u.platform}」</small>
      </span>
      <span className="tidy-pick">
        <select aria-label={`${u.name} 的平台`} value={pick.choice} disabled={busy} onChange={(e) => onPick({ ...pick, choice: e.target.value })}>
          <option value="">先不改</option>
          {AMAZON_SITE_LIST.map((s) => <option key={s.site} value={s.platform}>{s.label} {s.platform}</option>)}
          <option value={OTHER}>自己填</option>
        </select>
        {pick.choice === OTHER ? (
          <input data-order={u.orderId} aria-label={`${u.name} 的平台名`} aria-invalid={wrong || undefined} placeholder="平台或店铺名" maxLength={80} value={pick.text} disabled={busy} onChange={(e) => onPick({ ...pick, text: e.target.value })} />
        ) : null}
      </span>
    </li>
  );
}

function ConflictRow({ order: c }: { order: NameConflict }) {
  return (
    <li className="tidy-row">
      <span>
        <strong>{c.name}</strong>
        <small><bdi>{cleanOrderNo(c.orderNo)}</bdi> · {c.platform === c.to ? `「${c.to}」里已经有这个订单号` : `「${c.platform}」和「${c.to}」各有一单`}</small>
      </span>
    </li>
  );
}
