/** 转运商邮件里的费用（类型在 shared/contracts/forwarderFees.ts）。key 以 TRADE_KEY 开头，记完成本跟着刷新。 */
import type { ForwarderFee, ForwarderFeesDone } from "../../shared/contracts/forwarderFees.ts";
import { call, TRADE_KEY } from "./stockApi.ts";

export const FORWARDER_FEES_KEY = [...TRADE_KEY, "forwarder-fees"] as const;
export const fetchForwarderFees = () => call<{ items: ForwarderFee[] }>("/api/tidy/forwarder-fees").then((r) => r.items);
/** 记成转运费（apply），或以后不再提示（skip）。 */
export const resolveForwarderFees = (body: { apply?: string[]; skip?: string[] }) => call<ForwarderFeesDone>("/api/tidy/forwarder-fees", "POST", body);
