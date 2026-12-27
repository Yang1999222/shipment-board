import { useState, type FormEvent, type ReactNode } from "react";
import { guessCarrier, normalizeTrackingNo } from "../lib/tracking.ts";
import { CarrierChips } from "./CarrierChips.tsx";

/** Shared carrier + tracking fields for detail-page manual waybill entry. */
export function ManualTrackingForm({
  title,
  hint,
  submitLabel,
  initialTrackingNo = "",
  initialCarrier = "",
  busy = false,
  said,
  onSubmit,
}: {
  title: string;
  hint?: string;
  submitLabel: string;
  initialTrackingNo?: string;
  initialCarrier?: string;
  busy?: boolean;
  /** 存完说的话，写在按钮下面 */
  said?: ReactNode;
  onSubmit: (input: {
    trackingNo: string;
    carrier: string;
  }) => void | Promise<void>;
}) {
  const [trackingNo, setTrackingNo] = useState(initialTrackingNo);
  const [carrier, setCarrier] = useState(initialCarrier);
  const [localMsg, setLocalMsg] = useState("");
  // 别处改过这个包裹（上面的「编辑」、查件认出了承运商）：这里没动过的格子跟着换，免得再存时把旧的写回去
  const [from, setFrom] = useState({ no: initialTrackingNo, carrier: initialCarrier });
  if (from.no !== initialTrackingNo || from.carrier !== initialCarrier) {
    setFrom({ no: initialTrackingNo, carrier: initialCarrier });
    if (trackingNo === from.no) setTrackingNo(initialTrackingNo);
    if (carrier === from.carrier) setCarrier(initialCarrier);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const nextTrack = normalizeTrackingNo(trackingNo);
    if (!nextTrack) {
      setLocalMsg("请填写运单号");
      return;
    }
    setLocalMsg("");
    const guess = guessCarrier(nextTrack);
    const nextCarrier = carrier.trim() || guess?.name || "";
    if (!carrier.trim() && guess?.name) {
      setCarrier(guess.name);
    }
    await onSubmit({ trackingNo: nextTrack, carrier: nextCarrier });
  }

  return (
    <form className="manual-tracking-form" onSubmit={(e) => void handleSubmit(e)}>
      <div className="local-panel-head">
        <p className="local-badge">{title}</p>
      </div>
      {hint ? <p className="field-hint">{hint}</p> : null}
      <label className="field">
        <span>运单号</span>
        <input
          value={trackingNo}
          onChange={(e) => setTrackingNo(e.target.value)}
          placeholder="粘贴承运商运单号"
          autoComplete="off"
          disabled={busy}
        />
      </label>
      <label className="field">
        <span>承运商</span>
        <input
          value={carrier}
          onChange={(e) => setCarrier(e.target.value)}
          placeholder="可留空，按单号猜测"
          disabled={busy}
        />
      </label>
      <CarrierChips value={carrier} onPick={setCarrier} disabled={busy} />
      <button
        type="submit"
        className="btn-primary"
        disabled={busy || !trackingNo.trim()}
      >
        {busy ? "提交中…" : submitLabel}
      </button>
      {localMsg ? (
        <p className="form-msg" role="status">
          {localMsg}
        </p>
      ) : (
        said
      )}
    </form>
  );
}
