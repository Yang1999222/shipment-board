/**
 * 运单详情「编辑」框的存法。一次保存分三步：订单信息、运单号（承运商跟着它）、状态。
 * 前一步存进去、后一步没成时，说得清哪样存了，再点保存只存剩下的。
 */
import { carrierKey, platformName, realCarrier } from "../../shared/domain/names.ts";
import { normalizeTrackingNo } from "../../shared/domain/tracking.ts";
import { parseAmountText, parseLooseDay } from "../domain/orderInput.ts";
import {
  correctServerPackageStage,
  fetchServerOrderDetail,
  linkServerOrderPackage,
  patchServerOrderFields,
  setServerPackageTracking,
  type ApiOrder,
  type ApiOrderDetail,
} from "./ordersApi.ts";

export type EditForm = {
  itemName: string;
  platform: string;
  orderNo: string;
  orderedDay: string;
  amount: string;
  currency: string;
  eta: string;
  carrier: string;
  trackingNo: string;
  stage: string;
};
type Key = keyof EditForm;

/** Shanghai calendar day of an ISO instant, for <input type="date">. */
function shanghaiDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  return new Date(t + 8 * 3_600_000).toISOString().slice(0, 10);
}

function trimZeros(v: string | null | undefined) {
  if (!v) return "";
  return v.includes(".") ? v.replace(/(?:\.|(?<![0.]))0+$/, "") : v;
}

export function formFrom(detail: ApiOrderDetail, packageId: string | undefined): EditForm {
  const pkg = detail.packages?.find((p) => p.id === packageId);
  // 手动定过的预计送达优先，和页面上显示的是同一个；不然存完再点开，框里还是包裹自带的旧日期
  const eta = detail.fieldLocks?.expectedDeliveryDate?.locked ? detail.expectedDeliveryDate : pkg?.expectedDeliveryDate || detail.expectedDeliveryDate;
  return {
    itemName: detail.items?.[0]?.name || "",
    platform: detail.platform || "",
    orderNo: detail.orderNo || "",
    orderedDay: shanghaiDay(detail.orderedAt),
    amount: trimZeros(detail.amount),
    currency: detail.currency || "",
    eta: (eta || "").slice(0, 10),
    carrier: realCarrier(pkg?.carrier, pkg?.trackingNo),
    trackingNo: pkg?.trackingNo || "",
    stage: pkg?.stage || "pending_ship",
  };
}

const ORDER_KEYS: Key[] = ["itemName", "platform", "orderNo", "orderedDay", "amount", "currency", "eta"];
type Step = { label: string; keys: Key[] };

export const changedIn = (form: EditForm, base: EditForm, k: Key) => form[k].trim() !== base[k].trim();

/** 这次要存的几步，按先后。 */
export function stepsOf(form: EditForm, base: EditForm): Step[] {
  const on = (k: Key) => changedIn(form, base, k);
  const steps: Step[] = [];
  if (ORDER_KEYS.some(on)) steps.push({ label: "订单信息", keys: ORDER_KEYS });
  if (on("trackingNo") || on("carrier")) steps.push({ label: on("trackingNo") ? "运单号" : "承运商", keys: ["trackingNo", "carrier"] });
  if (on("stage")) steps.push({ label: "状态", keys: ["stage"] });
  return steps;
}

/** 点保存时先看一遍，存不了的说清楚；能存返回 null。 */
export function editProblem(form: EditForm, base: EditForm): string | null {
  if (!form.itemName.trim()) return "商品名称不能为空";
  if (!form.platform.trim()) return "购物平台不能为空";
  if (form.amount.trim() && !parseAmountText(form.amount)) return `金额「${form.amount}」看不出是多少，请只写一个数字`;
  if (form.eta.trim() && !parseLooseDay(form.eta)) return "预计送达看不懂，请写成 2026-12-10";
  if (!form.trackingNo.trim() && base.trackingNo) return "运单号不能清空；写错了可以直接改成对的";
  if (!form.trackingNo.trim() && changedIn(form, base, "carrier")) return "还没有运单号，承运商存不了；请把运单号一起填上";
  return null;
}

export type EditTarget = { orderId: string; packageId?: string };
export type EditState = { form: EditForm; base: EditForm; rowVersion?: number };
export type EditResult =
  /** order = 服务端回的整单（最后一步带回来的才算数）；没有就要重读 */
  | { ok: true; text: string; order?: ApiOrder }
  /** state = 框里接着显示的：存进去的已经不算改动了 */
  | { ok: false; text: string; saved: boolean; state: EditState };

class StepFailed extends Error {
  conflict: boolean;
  constructor(message: string, conflict = false) {
    super(message);
    this.conflict = conflict;
  }
}

function orderPatch({ form, base, rowVersion }: EditState): Parameters<typeof patchServerOrderFields>[1] {
  const on = (k: Key) => changedIn(form, base, k);
  const patch: Parameters<typeof patchServerOrderFields>[1] = {};
  if (on("itemName")) patch.itemName = form.itemName.trim();
  if (on("platform")) patch.platform = form.platform.trim();
  if (on("orderNo")) patch.orderNo = form.orderNo.trim() || null;
  if (on("orderedDay")) patch.orderedAt = form.orderedDay ? `${form.orderedDay}T00:00:00+08:00` : null;
  if (on("amount") || on("currency")) {
    const money = form.amount.trim() ? parseAmountText(form.amount) : null;
    patch.amount = money?.amount ?? null;
    patch.currency = form.currency || money?.currency || null;
  }
  if (on("eta")) patch.expectedDeliveryDate = form.eta.trim() ? parseLooseDay(form.eta) : null;
  // versioned: someone else's edit in between is a conflict
  return { ...patch, expectedVersion: rowVersion, reason: "detail_edit" };
}

/** 存一步；没成就抛错。返回服务端带回来的整单（有的话）。 */
async function runStep(step: Step, to: EditTarget, s: EditState): Promise<ApiOrder | undefined> {
  const { form } = s;
  if (step.keys === ORDER_KEYS) {
    const r = await patchServerOrderFields(to.orderId, orderPatch(s));
    if (!r.ok) throw new StepFailed(r.message || "保存订单失败", r.conflict === "version_mismatch");
    return r.order;
  }
  if (step.keys[0] === "stage") {
    const r = await correctServerPackageStage(to.packageId!, { toStage: form.stage, reason: "详情页手动修改" });
    if (!r.ok) throw new StepFailed(r.message || "修改状态失败");
    return undefined;
  }
  const trackingNo = form.trackingNo.trim();
  const carrier = form.carrier.trim();
  if (to.packageId) {
    const r = await setServerPackageTracking(to.packageId, { trackingNo, carrier });
    if (!r.ok) throw new StepFailed(r.message || "保存运单号失败");
    return undefined;
  }
  const r = await linkServerOrderPackage(to.orderId, { trackingNo, carrier: carrier || undefined });
  if (!r.ok) throw new StepFailed(r.message || "添加运单号失败");
  return r.order;
}

/** 重新读一次这一单；读不到、太慢都算没读到。 */
async function readAgain(orderId: string): Promise<ApiOrderDetail | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), 5_000)));
  const got = await Promise.race([fetchServerOrderDetail(orderId).catch(() => null), late]);
  clearTimeout(timer);
  return got;
}

const amountOf = (v: string) => (v.trim() ? (parseAmountText(v)?.amount ?? v) : "");
/** 写法不同、意思一样的也算一样（服务端存的是统一的写法）。 */
function sameValue(k: Key, a: string, b: string): boolean {
  if (k === "amount") return amountOf(a) === amountOf(b);
  if (k === "platform") return platformName(a) === platformName(b);
  if (k === "trackingNo") return normalizeTrackingNo(a) === normalizeTrackingNo(b);
  if (k === "carrier") return carrierKey(a) === carrierKey(b);
  return a.trim() === b.trim();
}

/** 这一步想改的，服务端现在是不是已经有了。 */
function alreadyIn(step: Step, { form, base }: EditState, fresh: ApiOrderDetail, to: EditTarget): boolean {
  const tracking = step.keys[0] === "trackingNo";
  if (tracking && !to.packageId) return Boolean(fresh.packages?.some((p) => sameValue("trackingNo", p.trackingNo ?? "", form.trackingNo)));
  const now = formFrom(fresh, to.packageId);
  // 承运商留空的，服务端会按单号认一个写上
  return step.keys.every((k) => !changedIn(form, base, k) || sameValue(k, form[k], now[k]) || (k === "carrier" && !form.carrier.trim() && changedIn(form, base, "trackingNo")));
}

/** 存一遍。全存上了框就能关；没全存上，返回还没存的那几样接着填。 */
export async function saveEdit(to: EditTarget, state: EditState): Promise<EditResult> {
  const steps = stepsOf(state.form, state.base);
  const allSaved = `已保存：${steps.map((s) => s.label).join("、")}。`;
  const done: Step[] = [];
  let order: ApiOrder | undefined;
  let rowVersion = state.rowVersion;
  let failure: unknown;
  /** 没成之后重新读到的 */
  let fresh: ApiOrderDetail | null = null;
  for (const step of steps) {
    try {
      order = await runStep(step, to, { ...state, rowVersion });
      rowVersion = order?.rowVersion ?? rowVersion;
    } catch (err) {
      fresh = await readAgain(to.orderId);
      // 没收到回应、说版本不对的，可能就是自己刚才那一次已经存进去了：是的话接着存下一步
      const refused = err instanceof StepFailed && !err.conflict;
      if (refused || !fresh || !alreadyIn(step, state, fresh, to)) {
        failure = err;
        break;
      }
      order = fresh;
      rowVersion = fresh.rowVersion;
    }
    done.push(step);
  }
  if (done.length === steps.length) return { ok: true, text: allSaved, order };

  // 没全存上：框里换成服务端现在的样子，还没存的留着
  const refused = failure instanceof StepFailed;
  const conflict = failure instanceof StepFailed && failure.conflict;
  const now = fresh ? formFrom(fresh, to.packageId) : null;
  const savedKeys = new Set(done.flatMap((s) => s.keys));
  const form = { ...state.form };
  const base = { ...state.base };
  for (const k of Object.keys(form) as Key[]) {
    if (now) {
      // 已经存了的、没动过的，跟服务端走；还没存的留着
      if (savedKeys.has(k) || !changedIn(state.form, state.base, k)) form[k] = now[k];
      base[k] = now[k];
    } else if (savedKeys.has(k)) base[k] = form[k];
  }

  const why = failure instanceof Error ? failure.message : String(failure);
  const [first, ...rest] = steps.slice(done.length).map((s) => s.label);
  const saved = done.length ? `已保存：${done.map((s) => s.label).join("、")}。` : "";
  const left = rest.length ? `${rest.join("、")}也还没存。` : "";
  let text: string;
  if (conflict && fresh) text = `${saved}这笔订单刚在别处改过，没动过的几格已换成最新的，你改的还留着：看一眼，再点保存。`;
  else if (conflict) text = `${saved}这笔订单刚被别处改过，最新的没读到，过一会儿再点保存。`;
  else if (refused) text = `${saved}没存上：${first}（${why}）。${left}${saved ? "再点保存只存剩下的。" : ""}`;
  else if (fresh) text = `${saved}没存上：${first}（刚才没连上看板）。${left}再点一次保存就行。`;
  else text = `${saved}没连上看板，不确定${first}存进去没有。${left}连上以后再点一次保存，已经存了的不会重复。`;
  return { ok: false, text, saved: done.length > 0, state: { form, base, rowVersion: fresh?.rowVersion ?? rowVersion } };
}
