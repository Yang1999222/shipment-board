import { carrierKey } from "../../shared/domain/names.ts";

/**
 * v2.61.1 常用承运商标签：点一下填进承运商。
 * 查件服务按这里的承运商查（TrackingMore 不再自己猜成别家，比如把 FedEx 的 12 位单号认成意大利邮政）。
 */
export const COMMON_CARRIERS = [
  "FedEx",
  "UPS",
  "DHL",
  "USPS",
  "顺丰速运",
  "顺丰国际",
  "DPD 中国",
  "中国邮政 EMS",
  "日本邮政",
  "黑猫（Yamato）",
  "佐川急便",
  "ECMS（易客满）",
] as const;

export function CarrierChips({
  value,
  onPick,
  disabled = false,
  allowAuto = true,
}: {
  value: string;
  onPick: (carrier: string) => void;
  disabled?: boolean;
  /** 显示「自动识别」（清空，按单号猜） */
  allowAuto?: boolean;
}) {
  const cur = carrierKey(value);
  return (
    <div className="carrier-chips" role="group" aria-label="选择承运商">
      {allowAuto ? (
        <button type="button" className="carrier-chip" aria-pressed={!cur} disabled={disabled} onClick={() => onPick("")}>
          自动识别
        </button>
      ) : null}
      {COMMON_CARRIERS.map((c) => (
        <button
          key={c}
          type="button"
          className="carrier-chip"
          aria-pressed={cur === carrierKey(c)}
          disabled={disabled}
          onClick={() => onPick(c)}
        >
          {c}
        </button>
      ))}
    </div>
  );
}
