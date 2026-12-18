import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { PLACES } from "../domain/places.ts";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import {
  customPlaceText,
  customPlacesKey,
  deleteCustomPlace,
  fetchCustomPlaces,
  fetchPlaceWords,
  placeWordsKey,
  saveCustomPlace,
  transitMapKey,
  type CustomPlaceForm,
  type PlaceWord,
} from "../lib/transitMapApi.ts";

const COUNTRY_LABEL: Record<string, string> = {
  CN: "中国大陆",
  HK: "香港",
  MO: "澳门",
  TW: "台湾",
  JP: "日本",
  KR: "韩国",
  US: "美国",
  CA: "加拿大",
  SG: "新加坡",
  TH: "泰国",
  MY: "马来西亚",
  AU: "澳大利亚",
  NZ: "新西兰",
  GB: "英国",
  DE: "德国",
  FR: "法国",
  NL: "荷兰",
};

/** 自带地名按国家分组（下拉用）。 */
const GROUPS = Object.keys(COUNTRY_LABEL)
  .map((c) => ({ country: c, places: PLACES.filter((p) => p.country === c).sort((a, b) => a.tier - b.tier || a.label.localeCompare(b.label, "zh")) }))
  .filter((g) => g.places.length);

/**
 * v2.23.0 运输地图「认不出的地名」：列出物流里常出现、但地名表认不出的词，
 * 可以对应到已有地点、加成新地点（填经纬度），或标成「不是地名」。都存在本机。
 */
export function PlaceWordsCard() {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const qc = useQueryClient();
  const words = useQuery({ queryKey: placeWordsKey, queryFn: fetchPlaceWords, enabled: open });
  const custom = useQuery({ queryKey: customPlacesKey, queryFn: fetchCustomPlaces, enabled: open });

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: placeWordsKey }),
      qc.invalidateQueries({ queryKey: customPlacesKey }),
      qc.invalidateQueries({ queryKey: transitMapKey }),
    ]);
  };

  const save = async (form: CustomPlaceForm) => {
    setMsg("");
    try {
      await saveCustomPlace(form);
      setEditing(null);
      setMsg("ignored" in form ? `「${form.alias}」以后不再列出。` : `已加上「${form.alias}」，地图上会按它重新画。`);
      await refresh();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const remove = async (id: string, alias: string) => {
    setMsg("");
    try {
      await deleteCustomPlace(id);
      setMsg(`已删掉「${alias}」。`);
      await refresh();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const list = words.data?.words || [];
  return (
    <details className="tm-card tm-words" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        认不出的地名
        {words.data ? <span className="tm-words-n">{list.length}</span> : null}
      </summary>
      <p className="tm-muted">
        最近 {words.data?.windowDays ?? 180} 天的物流里，地名表认不出的词。对应到一个地方后，以后的物流会按它画在地图上。只存在这台电脑的看板里。
      </p>
      {words.isLoading ? <p className="tm-muted">正在看物流…</p> : null}
      {words.isError ? <p className="tm-muted">读不出来：{(words.error as Error).message}</p> : null}
      {words.data && !list.length ? <p className="tm-muted">没有认不出的地名了。</p> : null}
      {list.length ? (
        <ul className="tm-words-list">
          {list.map((w) => (
            <li key={w.word}>
              <div className="tm-words-row">
                <div className="tm-words-main">
                  <strong>{w.word}</strong>
                  <span className="tm-muted">
                    {w.packages} 票 · {w.events} 条 · {formatRelativeZh(w.lastAt)}
                  </span>
                  <span className="tm-words-example" title={w.example}>
                    {w.example}
                  </span>
                </div>
                {editing !== w.word ? (
                  <button type="button" className="tm-link" data-strong="true" onClick={() => (setEditing(w.word), setMsg(""))}>
                    设为地点
                  </button>
                ) : null}
              </div>
              {editing === w.word ? <WordForm word={w} onSave={save} onCancel={() => setEditing(null)} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {msg ? (
        <p className="tm-words-msg" role="status">
          {msg}
        </p>
      ) : null}
      {custom.data?.length ? (
        <div className="tm-words-custom">
          <h4>已加的地名</h4>
          <ul>
            {custom.data.map((c) => (
              <li key={c.id}>
                <span>
                  <strong>{c.alias}</strong> <span className="tm-muted">{customPlaceText(c)}</span>
                </span>
                <button type="button" className="tm-link" onClick={() => void remove(c.id, c.alias)} aria-label={`删掉地名 ${c.alias}`}>
                  删除
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </details>
  );
}

function WordForm({ word, onSave, onCancel }: { word: PlaceWord; onSave: (f: CustomPlaceForm) => void; onCancel: () => void }) {
  const ids = useId();
  const [alias, setAlias] = useState(word.word);
  const [mode, setMode] = useState<"same" | "new">("same");
  const [placeKey, setPlaceKey] = useState("");
  const [label, setLabel] = useState(word.word);
  const [lat, setLat] = useState("");
  const [lon, setLon] = useState("");
  const [country, setCountry] = useState("CN");
  const canSave = useMemo(
    () => alias.trim().length >= 2 && (mode === "same" ? Boolean(placeKey) : lat.trim() !== "" && lon.trim() !== ""),
    [alias, mode, placeKey, lat, lon],
  );
  return (
    <form
      className="tm-words-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!canSave) return;
        onSave(mode === "same" ? { alias: alias.trim(), placeKey } : { alias: alias.trim(), label: label.trim(), lat: lat.trim(), lon: lon.trim(), country });
      }}
    >
      <label htmlFor={`${ids}-alias`}>物流里的词</label>
      <input id={`${ids}-alias`} value={alias} onChange={(e) => setAlias(e.target.value)} />
      <span className="tm-hint">可以删短一点（比如只留「白云镇」），包含这个词的物流都会认成这里。</span>
      <div className="tm-words-mode" role="radiogroup" aria-label="对应到">
        <label>
          <input type="radio" name={`${ids}-mode`} checked={mode === "same"} onChange={() => setMode("same")} /> 就是已有的地方
        </label>
        <label>
          <input type="radio" name={`${ids}-mode`} checked={mode === "new"} onChange={() => setMode("new")} /> 新地点
        </label>
      </div>
      {mode === "same" ? (
        <select aria-label="已有的地方" value={placeKey} onChange={(e) => setPlaceKey(e.target.value)}>
          <option value="">选一个地方…</option>
          {GROUPS.map((g) => (
            <optgroup key={g.country} label={COUNTRY_LABEL[g.country]}>
              {g.places.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                  {p.tier === 1 ? "（省 / 州）" : p.tier === 2 ? "（国家）" : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      ) : (
        <div className="tm-words-new">
          <label>
            名字
            <input value={label} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <label>
            国家 / 地区
            <select value={country} onChange={(e) => setCountry(e.target.value)}>
              {Object.entries(COUNTRY_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            纬度
            <input inputMode="decimal" placeholder="23.13" value={lat} onChange={(e) => setLat(e.target.value)} />
          </label>
          <label>
            经度
            <input inputMode="decimal" placeholder="113.26" value={lon} onChange={(e) => setLon(e.target.value)} />
          </label>
          <span className="tm-hint">北纬、东经是正数，南纬、西经是负数。只用来在地图上画点，到城市附近就行。</span>
        </div>
      )}
      <div className="tm-words-actions">
        <button type="submit" className="tm-btn" data-primary="true" disabled={!canSave}>
          保存
        </button>
        <button type="button" className="tm-btn" onClick={() => onSave({ alias: alias.trim() || word.word, ignored: true })}>
          不是地名
        </button>
        <button type="button" className="tm-link" onClick={onCancel}>
          取消
        </button>
      </div>
    </form>
  );
}
