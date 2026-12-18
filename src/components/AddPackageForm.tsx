import { useState, type FormEvent } from "react";
import { guessCarrier, normalizeTrackingNo } from "../lib/tracking.ts";

export function AddPackageForm({
  onAdd,
}: {
  onAdd: (input: {
    trackingNo: string;
    itemNote: string;
    carrier?: string;
  }) => void;
}) {
  const [trackingNo, setTrackingNo] = useState("");
  const [itemNote, setItemNote] = useState("");
  const [carrier, setCarrier] = useState("");
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  const guessed = guessCarrier(trackingNo);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setOk("");
    try {
      onAdd({
        trackingNo: normalizeTrackingNo(trackingNo),
        itemNote,
        carrier: carrier.trim() || guessed?.name,
      });
      setTrackingNo("");
      setItemNote("");
      setCarrier("");
      setOk("已录入，可在下方清单查看并查询动态。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <section className="section add-section" aria-labelledby="add-heading">
      <div className="section-label">
        <h2 id="add-heading">录入单号</h2>
        <p>本地保存，可随时查轨迹</p>
      </div>
      <form className="add-form" onSubmit={handleSubmit}>
        <label className="field">
          <span>运单号</span>
          <input
            name="trackingNo"
            value={trackingNo}
            onChange={(e) => {
              setTrackingNo(e.target.value);
              setOk("");
              setError("");
            }}
            placeholder="例如 1234567890 或 SF1234567890"
            autoComplete="off"
            required
          />
          {guessed ? (
            <span className="field-hint">识别为 {guessed.name}</span>
          ) : trackingNo.trim() ? (
            <span className="field-hint">未识别承运商，可手动填写</span>
          ) : null}
        </label>
        <label className="field">
          <span>物品备注</span>
          <input
            name="itemNote"
            value={itemNote}
            onChange={(e) => {
              setItemNote(e.target.value);
              setOk("");
              setError("");
            }}
            placeholder="例如 Whoop 表带 / 转 DHL 清关"
            required
          />
        </label>
        <label className="field">
          <span>承运商（可选）</span>
          <input
            name="carrier"
            value={carrier}
            onChange={(e) => setCarrier(e.target.value)}
            placeholder={guessed?.name || "DHL / 顺丰 / ECMS…"}
            autoComplete="off"
          />
        </label>
        <div className="add-actions">
          <button type="submit" className="btn-primary">
            保存并跟踪
          </button>
          {error ? (
            <p className="form-msg form-msg-error" role="alert">
              {error}
            </p>
          ) : null}
          {ok ? (
            <p className="form-msg form-msg-ok" role="status">
              {ok}
            </p>
          ) : null}
        </div>
      </form>
    </section>
  );
}
