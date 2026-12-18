/**
 * v2.58.0 运单详情「运输段与单号」里手动加入后续转运单（转运商回传的国内单号、下一段转运单）。
 * 加入后开一段新的运输段，包裹的当前单号换成新单号，自动查件跟着新单号走。
 */
import { useId, useState } from "react";
import { addFollowupLeg, checkTrackingNo, FOLLOWUP_CARRIERS } from "../lib/legsApi.ts";
import { CarrierChips } from "./CarrierChips.tsx";

export function FollowupLegForm({
  packageId,
  nextSeq,
  onDone,
  onCancel,
}: {
  packageId: string;
  nextSeq: number;
  onDone: (trackingNo: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [carrier, setCarrier] = useState("");
  const [no, setNo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const c = checkTrackingNo(no);
    if (c.error) {
      setError(c.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await addFollowupLeg(packageId, { carrier: carrier.trim(), trackingNo: c.value });
      onDone(c.value);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="detail-leg-form"
      aria-label="添加后续单号"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <p className="detail-leg-form-title">
        第 {nextSeq} 段 · 后续单号
      </p>
      <label>
        <span>单号</span>
        <input
          autoFocus
          className="mono-track"
          value={no}
          maxLength={80}
          placeholder="转运商回传的国内单号 / 下一段运单号"
          aria-invalid={Boolean(error)}
          aria-describedby={`${id}-hint`}
          onChange={(e) => {
            setNo(e.target.value);
            setError(null);
          }}
        />
      </label>
      <label>
        <span>承运商</span>
        <input list={`${id}-carriers`} value={carrier} maxLength={60} placeholder="如 顺丰速运（可不填）" onChange={(e) => setCarrier(e.target.value)} />
        <datalist id={`${id}-carriers`}>
          {FOLLOWUP_CARRIERS.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </label>
      <CarrierChips value={carrier} onPick={setCarrier} disabled={busy} allowAuto={false} />
      <p id={`${id}-hint`} className={error ? "detail-leg-form-error" : "field-hint"} role={error ? "alert" : undefined}>
        {error ?? "加入后上一段收尾，包裹的当前单号换成这个，之后自动查件按新单号查；填错了可以删掉这一段。"}
      </p>
      <div className="detail-leg-form-actions">
        <button type="button" className="btn-ghost btn-sm" onClick={onCancel} disabled={busy}>
          取消
        </button>
        <button type="submit" className="btn-primary btn-sm" disabled={busy || !no.trim()}>
          {busy ? "加入中…" : "加入"}
        </button>
      </div>
    </form>
  );
}
