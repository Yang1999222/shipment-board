/**
 * v3 设置 · 标签与分类 · 品牌和压货天数（需求 R4.2–R4.4）。
 * 品牌按商品名自动认出来，这里改名、加别名、合并、标「这不是品牌」，和单独设压货天数。
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { BRAND_NAME_MAX, UNSOLD_DAYS_MAX } from "../../shared/domain/brand.ts";
import { createBrand, ignoreBrand, mergeBrand, refreshBrands, restoreBrand, saveUnsoldDays, updateBrand, useBrands, type BrandRow, type BrandsData } from "../lib/brandsApi.ts";

type Form = { id: string; name: string; aliases: string; days: string };
const formOf = (b: BrandRow): Form => ({ id: b.id, name: b.name, aliases: b.aliases.join("、"), days: b.unsoldDays == null ? "" : String(b.unsoldDays) });

export function BrandSettings({ onNotify }: { onNotify?: (text: string, tone?: "ok" | "error") => void } = {}) {
  const qc = useQueryClient();
  const q = useBrands();
  const d = q.data;
  const [sel, setSel] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [into, setInto] = useState("");
  const [find, setFind] = useState("");
  const [newName, setNewName] = useState("");
  const [days, setDays] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; warn?: boolean } | null>(null);
  /** 结果写在底部提示条里：这一页很长，写在固定的一处常常在屏幕外 */
  const say = (text: string, warn = false) => (onNotify ? onNotify(text, warn ? "error" : "ok") : setMsg({ text, warn }));

  const all = d?.brands ?? [];
  const word = find.trim().toLowerCase();
  const shown = word ? all.filter((b) => [b.name, ...b.aliases].some((t) => t.toLowerCase().includes(word))) : all;
  const cur = all.find((b) => b.id === sel) ?? null;
  const f = cur ? (form?.id === cur.id ? form : formOf(cur)) : null;
  const base = cur ? formOf(cur) : null;
  const dirty = Boolean(f && base && (f.name.trim() !== base.name || f.aliases.trim() !== base.aliases || f.days.trim() !== base.days));
  const globalDays = days ?? String(d?.unsoldDays ?? "");

  async function run<T extends BrandsData>(job: () => Promise<T>, ok: (r: T) => string): Promise<T | null> {
    if (busy) return null;
    setBusy(true);
    setMsg(null);
    try {
      const r = await job();
      await refreshBrands(qc, r);
      say(ok(r));
      return r;
    } catch (e) {
      say(e instanceof Error ? e.message : "没有保存", true);
      return null;
    } finally {
      setBusy(false);
    }
  }
  const pick = (id: string | null) => {
    setSel(id);
    setForm(null);
    setInto("");
  };
  async function saveDays() {
    setBusy(true);
    setMsg(null);
    try {
      await saveUnsoldDays(Number(globalDays));
      await refreshBrands(qc);
      setDays(null);
      say(`默认压货天数已改为 ${globalDays} 天`);
    } catch (e) {
      say(e instanceof Error ? e.message : "没有保存", true);
    }
    setBusy(false);
  }

  return (
    <div className="tagset brandset">
      <p className="field-hint">
        品牌按商品名自动认出来，不用一个个填。认错了在这里改名、合并，或者标成「这不是品牌」；改过的以后都沿用。单件货的品牌在库存总表里改。
      </p>
      <form
        className="catset-field brandset-global"
        onSubmit={(e) => {
          e.preventDefault();
          void saveDays();
        }}
      >
        <label>
          上架多少天没卖出算压货（默认）
          <input type="number" min={1} max={UNSOLD_DAYS_MAX} inputMode="numeric" value={globalDays} disabled={!d} onChange={(e) => setDays(e.target.value)} />
        </label>
        <button type="submit" className="btn-secondary btn-sm" disabled={busy || days === null || !/^\d+$/.test(globalDays) || Number(globalDays) === d?.unsoldDays}>
          保存天数
        </button>
        <span className="field-hint">品牌单独设的优先，其次是分类上设的，都没设用这个。</span>
      </form>

      {msg ? (
        <p className={msg.warn ? "form-msg form-msg-warn" : "form-msg"} role="status">
          {msg.text}
        </p>
      ) : null}
      {q.isError ? <p className="form-msg form-msg-warn">读不到品牌：{String((q.error as Error)?.message || q.error)}</p> : null}

      <div className="catset-split">
        <div className="catset-tree">
          <div className="catset-none">
            <span>
              没认出品牌 · <strong>{d?.unbranded ?? 0}</strong> 件
            </span>
          </div>
          {all.length > 12 ? <input className="brandset-find" type="search" value={find} placeholder="找品牌" aria-label="找品牌" onChange={(e) => setFind(e.target.value)} /> : null}
          {shown.length ? (
            <ul className="catset-list brandset-list" aria-label="品牌">
              {shown.map((b) => (
                <li key={b.id}>
                  <div className="catset-row" data-selected={sel === b.id ? "true" : undefined}>
                    <button type="button" className="catset-pick" aria-pressed={sel === b.id} onClick={() => pick(b.id)}>
                      <span className="catset-name">{b.name}</span>
                      {b.auto ? <span className="catset-auto" title="按商品名自动认出来的，还没改过">自动</span> : null}
                      {b.unsoldDays != null ? <span className="catset-auto" title="单独设的压货天数">{b.unsoldDays} 天</span> : null}
                      <span className="catset-n">{b.units} 件</span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : d ? (
            <p className="tagset-empty">{word ? "没有对得上的品牌。" : "还没有品牌。录入订单后会按商品名自动认出来。"}</p>
          ) : null}
          <form
            className="catset-add"
            onSubmit={(e) => {
              e.preventDefault();
              const n = newName.trim();
              if (n) void run(() => createBrand({ name: n }), () => `已新建品牌「${n}」`).then((r) => r && (setNewName(""), pick(r.brands.find((b) => b.name === n)?.id ?? null)));
            }}
          >
            <input value={newName} maxLength={BRAND_NAME_MAX} placeholder="新品牌名" aria-label="新品牌名" onChange={(e) => setNewName(e.target.value)} />
            <button type="submit" className="btn-secondary btn-sm" disabled={busy || !newName.trim()}>
              添加品牌
            </button>
          </form>
        </div>

        <div className="catset-detail" aria-live="polite">
          {!cur || !f ? (
            <p className="field-hint">在左边选一个品牌来改名、加别名、设压货天数或合并。</p>
          ) : (
            <>
              <header className="catset-detail-head">
                <strong>{cur.name}</strong>
                <span className="catset-n">{cur.units} 件</span>
              </header>
              <form
                className="brandset-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(() => updateBrand(cur.id, { name: f.name, aliases: f.aliases, unsoldDays: f.days.trim() }), () => "已保存").then((r) => r && setForm(null));
                }}
              >
                <div className="catset-field">
                  <label>
                    名字
                    <input value={f.name} maxLength={BRAND_NAME_MAX} onChange={(e) => setForm({ ...f, name: e.target.value })} />
                  </label>
                </div>
                <div className="catset-field">
                  <label>
                    别名（商品名里写成这些也算它，用逗号或顿号隔开）
                    <textarea rows={2} value={f.aliases} placeholder="例如：日文、中文写法" onChange={(e) => setForm({ ...f, aliases: e.target.value })} />
                  </label>
                </div>
                <div className="catset-field">
                  <label>
                    压货天数（留空 = 用分类或默认的）
                    <input type="number" min={1} max={UNSOLD_DAYS_MAX} inputMode="numeric" value={f.days} placeholder="没单独设" onChange={(e) => setForm({ ...f, days: e.target.value })} />
                  </label>
                  <button type="submit" className="btn-secondary btn-sm" disabled={busy || !dirty || !f.name.trim()}>
                    保存
                  </button>
                </div>
              </form>
              {all.length > 1 ? (
                <div className="catset-field">
                  <label>
                    其实是同一个品牌，合并到…
                    <select value={into} onChange={(e) => setInto(e.target.value)}>
                      <option value="">选一个品牌</option>
                      {all
                        .filter((b) => b.id !== cur.id)
                        .map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={busy || !into}
                    title="货都归过去，这个名字留作那边的别名"
                    onClick={() => void run(() => mergeBrand(cur.id, into), (r) => `已把「${cur.name}」合并到「${all.find((b) => b.id === into)?.name ?? ""}」（${r.moved} 件）`).then((r) => r && pick(into))}
                  >
                    合并
                  </button>
                </div>
              ) : null}
              <div className="catset-danger">
                <button
                  type="button"
                  className="btn-danger-ghost btn-sm"
                  disabled={busy}
                  title="这些货的品牌清空，以后商品名里有这个词也不当品牌。可以恢复"
                  onClick={() => void run(() => ignoreBrand(cur.id), () => `「${cur.name}」不再当品牌`).then((r) => r && pick(null))}
                >
                  「{cur.name}」不是品牌
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {d?.ignored.length ? (
        <details className="brandset-ignored">
          <summary>标成「不是品牌」的 {d.ignored.length} 个</summary>
          <ul>
            {d.ignored.map((b) => (
              <li key={b.id}>
                {b.name}
                <button type="button" className="tm-link" disabled={busy} onClick={() => void run(() => restoreBrand(b.id), () => `「${b.name}」已恢复`)}>
                  恢复
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
