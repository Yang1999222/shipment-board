/**
 * v3 改品牌（库存单件详情里用）：选一个已有的、填一个新的、不标品牌、改回自动认。
 * 改的是这个商品：同名的货一起变，以后买的也沿用。
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { BRAND_NAME_MAX } from "../../shared/domain/brand.ts";
import { refreshBrands, setProductBrand, useBrands } from "../lib/brandsApi.ts";

export function BrandPicker({ unitIds, brand, label, onSaved }: {
  unitIds: string[];
  brand: { name: string; source: "auto" | "manual" } | null;
  /** 批量改时只显示这个按钮，不显示现在的品牌 */
  label?: string;
  onSaved?: (message: string) => void;
}) {
  const qc = useQueryClient();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const all = useBrands(open);

  async function save(body: { name: string } | { brandId: null } | { auto: true }) {
    setBusy(true);
    setError("");
    try {
      const r = await setProductBrand({ unitIds, ...body });
      await refreshBrands(qc);
      setOpen(false);
      onSaved?.(`${r.brand ? `品牌改为「${r.brand.name}」` : "auto" in body ? "已改回自动认品牌" : "已设为不标品牌"}，同名的 ${r.units} 件一起改了`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "没有保存");
    }
    setBusy(false);
  }

  if (!open) {
    return (
      <span className="brandpick">
        {label ? null : (brand?.name ?? "没认出来")}
        <button
          type="button"
          className={label ? "btn-ghost btn-sm" : "tm-link"}
          onClick={() => {
            setName(brand?.name ?? "");
            setError("");
            setOpen(true);
          }}
        >
          {label ?? (brand ? "改" : "填品牌")}
        </button>
      </span>
    );
  }
  return (
    <form
      className="brandpick"
      data-open="true"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) void save({ name });
      }}
    >
      <input list={listId} value={name} maxLength={BRAND_NAME_MAX} aria-label="品牌" placeholder="选一个或填新的" autoFocus disabled={busy} onChange={(e) => setName(e.target.value)} />
      <datalist id={listId}>
        {(all.data?.brands ?? []).map((b) => (
          <option key={b.id} value={b.name} />
        ))}
      </datalist>
      <button type="submit" className="btn-secondary btn-sm" disabled={busy || !name.trim() || name.trim() === brand?.name}>
        {busy ? "保存中…" : "保存"}
      </button>
      <button type="button" className="tm-link" disabled={busy} onClick={() => void save({ brandId: null })}>
        不标品牌
      </button>
      {brand?.source === "manual" || label ? (
        <button type="button" className="tm-link" disabled={busy} onClick={() => void save({ auto: true })}>
          改回自动
        </button>
      ) : null}
      <button type="button" className="tm-link" disabled={busy} onClick={() => setOpen(false)}>
        取消
      </button>
      {error ? (
        <span className="form-msg form-msg-warn" role="alert">
          {error}
        </span>
      ) : null}
    </form>
  );
}
