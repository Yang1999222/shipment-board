/**
 * Row and order actions with their busy keys and toasts: 「已签收」 / undo a
 * package, confirm / undo fulfillment, create an order from the add form.
 */
import { useCallback, useRef, useState } from "react";
import type { ConfirmedOrderInput } from "../components/AddOrderPanel.tsx";
import { undoToast, type ToastExtra, type ToastMessage } from "../components/Toast.tsx";
import {
  completeServerPackage,
  confirmServerOrderFulfillment,
  createServerOrder,
  undoCompleteServerPackage,
  undoConfirmServerOrderFulfillment,
} from "../lib/ordersApi.ts";
import type { ForwardingData } from "../lib/forwardingApi.ts";
import type { BoardDataActions } from "../queries/boardData.ts";
import { deleteShipments as apiDelete, deleteTargets, restoreText, restoreTrash as apiRestore } from "../lib/trashApi.ts";
import { askFirst, canReceive, parcelName } from "../lib/received.ts";
import { packageStageLabel } from "../lib/syncHealth.ts";
import type { Shipment } from "../types.ts";

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function useOrderActions({
  apiOnline,
  data,
  forwarding,
  onCreated,
}: {
  apiOnline: boolean;
  data: BoardDataActions;
  /** 哪些包裹走转运、到没到过仓：点「已签收」时用 */
  forwarding?: ForwardingData;
  /** After an order is created (the ledger resets its filter to 全部). */
  onCreated?: () => void;
}) {
  // Keys of actions in flight ("<pageId>" for a row, "fulfill:<orderId>").
  // A set, so a second click elsewhere never re-enables the first button.
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const busyRef = useRef(new Set<string>());
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastSeq = useRef(0);
  const dismissToast = useCallback(() => setToast(null), []);

  function notify(
    text: string,
    tone: ToastMessage["tone"] = "ok",
    action?: ToastMessage["action"],
    extra?: ToastExtra,
  ) {
    toastSeq.current += 1;
    setToast({ id: toastSeq.current, text, tone, action, ...extra });
  }

  /**
   * v2.31.0 恢复最近删除里的运单（撤销删除也走这里）。onView：「查看」按钮，
   * 只恢复一个时给。成功返回 true。
   */
  async function restoreDeleted(ids: string[], onView?: (orderId: string, packageId: string | null) => void): Promise<boolean> {
    try {
      const r = await apiRestore(ids);
      await data.refreshAll();
      const { text, toRead } = restoreText(r);
      const one = r.restored.length === 1 ? r.restored[0]! : null;
      notify(
        text,
        r.failed.length || !r.restored.length ? "error" : "ok",
        one && onView ? { label: "查看", run: () => onView(one.orderId, one.packageId) } : undefined,
        // 要人看完再去核对的，默认的 3.5 秒读不完
        toRead ? { durationMs: 15_000 } : undefined,
      );
      return r.restored.length > 0;
    } catch (err) {
      notify(errText(err), "error");
      return false;
    }
  }

  /**
   * v2.31.0 删除运单（软删除，最近删除保留 30 天）。提示条 10 秒内可撤销。
   */
  async function deleteShipments(list: Shipment[], opts: { withBill: boolean; stageLabel?: (s: Shipment) => string }): Promise<boolean> {
    const able = list.filter((s) => s.source === "server" && s.serverOrderId);
    const items = deleteTargets(able).map((t, i) => ({ ...t, stageLabel: opts.stageLabel?.(able[i]!) }));
    if (!items.length) {
      notify("只有服务端台账里的运单可以删除。", "error");
      return false;
    }
    try {
      const r = await apiDelete(items, opts.withBill);
      if (!r.ok) {
        notify(r.message || "删除失败", "error");
        return false;
      }
      await data.refreshAll();
      const ids = r.deleted.map((e) => e.id);
      if (!ids.length) {
        notify("这些运单已经不在了（可能刚被删除）。", "error");
        return false;
      }
      notify(
        `已删除 ${ids.length} 个运单`,
        "ok",
        { label: "撤销", run: () => void restoreDeleted(ids) },
        { durationMs: 10_000, hint: "10 秒内可撤销 · 30 天内可在「设置 · 最近删除」恢复" },
      );
      return true;
    } catch (err) {
      notify(errText(err), "error");
      return false;
    }
  }

  /** 还没从转运仓发出来的先问一句（lib/received.ts） */
  function sureReceived(list: readonly Shipment[]): boolean {
    const ask = askFirst(list, forwarding);
    return !ask || window.confirm(ask);
  }

  /**
   * 几个一起标、一起撤销：逐个来，最后说一句。撤销只撤这次标上的，本来就签收了的不动；
   * before 是前一步刚标上的（同一箱的那一个），一起撤。
   */
  async function markMany(ids: readonly string[], say: (n: number) => string, { undo = false, before = [] as readonly string[] } = {}): Promise<void> {
    const key = `box:${ids[0]}`;
    if (!ids.length || !claimBusy(key)) return;
    const done = [...before];
    const fails: string[] = [];
    for (const id of ids) {
      try {
        const r = undo ? await undoCompleteServerPackage(id) : await completeServerPackage(id);
        if (!r.ok) fails.push(r.message || "没说原因");
        else if (undo || !("already" in r && r.already)) done.push(id);
      } catch (err) {
        fails.push(errText(err));
      }
    }
    try {
      await data.refreshAll();
    } finally {
      setBusy(key, false);
    }
    const text = done.length || fails.length ? say(done.length) : "本来就是「已签收」了";
    const back = undo || !done.length ? null : undoToast(() => void markMany(done, (n) => `已撤销 ${n} 个，改回原来的状态`, { undo: true }));
    notify(fails.length ? `${text}；${fails.length} 个没成功：${fails[0]}` : text, fails.length ? "error" : "ok", back?.[0], back?.[1]);
  }

  /** 我的转运里勾选几个一起标、整箱一起标。问了一句、点了「取消」的返回 false。 */
  async function markDelivered(list: readonly Shipment[], say = (n: number) => `${n} 个包裹已签收`): Promise<boolean> {
    const todo = list.filter(canReceive);
    if (!todo.length) notify("选中的本来就签收了");
    else if (!sureReceived(todo)) return false;
    else await markMany(todo.map((s) => s.serverPackageId!), say);
    return true;
  }

  function setBusy(key: string, on: boolean) {
    if (on) busyRef.current.add(key);
    else busyRef.current.delete(key);
    setBusyKeys((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  /** Claim a busy key; false when that action is already running. */
  function claimBusy(key: string): boolean {
    if (busyRef.current.has(key)) return false;
    setBusy(key, true);
    return true;
  }

  async function completeShipment(shipment: Shipment) {
    const anchor = shipment.pageId || shipment.id;
    if (!shipment.serverPackageId || busyRef.current.has(anchor) || !sureReceived([shipment]) || !claimBusy(anchor)) return;
    try {
      const result = await completeServerPackage(shipment.serverPackageId);
      if (!result.ok) {
        notify(result.message || "没标上，再点一次试试", "error");
        return;
      }
      await data.patchOrdersForPackage(shipment.serverPackageId, shipment.serverOrderId);
      const mates = result.boxmates ?? [];
      if (result.already) {
        notify(`本来就是「已签收」了：${parcelName(shipment)}`);
        return;
      }
      // 标完的从主界面、物流动态检测上消失：撤销要给够时间
      const [undo, extra] = undoToast(() => void undoCompleteShipment(shipment));
      const own = [shipment.serverPackageId];
      const also = mates.length ? { label: "一起标上", run: () => void markMany(mates, (n) => `这一箱的 ${n} 个包裹已签收`, { before: own }) } : undefined;
      notify(`已签收：${parcelName(shipment)}${mates.length ? `。同一箱还有 ${mates.length} 个没标` : ""}`, "ok", undo, { ...extra, hint: "10 秒内可撤销，之后在「清单」里也能撤销", also });
    } catch (err) {
      notify(errText(err), "error");
    } finally {
      setBusy(anchor, false);
    }
  }

  async function undoCompleteShipment(shipment: Shipment) {
    const anchor = shipment.pageId || shipment.id;
    if (!claimBusy(anchor)) return;
    try {
      if (!shipment.serverPackageId) return;
      const result = await undoCompleteServerPackage(shipment.serverPackageId);
      if (!result.ok) {
        notify(result.message || "没撤销成，再点一次试试", "error");
        return;
      }
      await data.patchOrdersForPackage(shipment.serverPackageId, shipment.serverOrderId);
      notify(`已撤销「已签收」：${parcelName(shipment)}${result.restoredStage ? `，改回「${packageStageLabel(result.restoredStage)}」` : ""}`);
    } catch (err) {
      notify(errText(err), "error");
    } finally {
      setBusy(anchor, false);
    }
  }

  async function confirmFulfillment(shipment: Shipment) {
    const orderId = shipment.serverOrderId;
    if (!orderId) {
      notify("仅服务端订单可确认履约。", "error");
      return;
    }
    const key = `fulfill:${orderId}`;
    if (!claimBusy(key)) return;
    try {
      const result = await confirmServerOrderFulfillment(orderId);
      if (!result.ok) {
        notify(result.message || "确认履约失败", "error");
        return;
      }
      await data.patchOrders([orderId]);
      notify(
        result.status ? `已确认履约：订单现为「${result.status}」` : "已确认履约覆盖",
        "ok",
        { label: "撤销", run: () => void undoConfirmFulfillment(shipment) },
      );
    } catch (err) {
      notify(errText(err), "error");
    } finally {
      setBusy(key, false);
    }
  }

  async function undoConfirmFulfillment(shipment: Shipment) {
    const orderId = shipment.serverOrderId;
    if (!orderId) {
      notify("仅服务端订单可撤销履约确认。", "error");
      return;
    }
    const key = `fulfill:${orderId}`;
    if (!claimBusy(key)) return;
    try {
      const result = await undoConfirmServerOrderFulfillment(orderId);
      if (!result.ok) {
        notify(result.message || "撤销履约确认失败", "error");
        return;
      }
      await data.patchOrders([orderId]);
      notify(
        result.status ? `已撤销履约确认：订单现为「${result.status}」` : "已撤销履约覆盖确认",
      );
    } catch (err) {
      notify(errText(err), "error");
    } finally {
      setBusy(key, false);
    }
  }

  /** The add form's confirm: server only (方案 13); never a local draft. */
  async function createOrder(
    input: ConfirmedOrderInput,
  ): Promise<{ ok: boolean; message: string; orderId?: string; orderItemId?: string | null; packageId?: string | null }> {
    if (!apiOnline) {
      return {
        ok: false,
        message: "服务端离线，未保存。请先启动 API（npm run server）再录入。",
      };
    }
    try {
      const result = await createServerOrder(input);
      if (result.ok) {
        if (result.order?.id) await data.patchOrders([result.order.id]);
        else await data.refreshOrders();
        onCreated?.();
        const waiting = input.parcels?.filter((p) => !p.trackingNo?.trim()).length ?? 0;
        return {
          ok: true,
          message:
            (input.parcels?.length ?? 1) > 1
              ? `订单已保存，一共 ${input.parcels!.length} 个包裹${waiting ? `，${waiting} 个还没有单号` : ""}。`
              : (input.parcels?.[0]?.items.length ?? 1) > 1
                ? `订单已保存，一共 ${input.parcels![0]!.items.length} 样物品。`
                : "订单已保存。",
          // v2.32.0 新增订单里的图片传到这一单
          orderId: result.order?.id,
          orderItemId: (result.order?.items?.find((i) => i.name === input.itemNote.trim()) ?? result.order?.items?.[0])?.id ?? null,
          packageId: result.order?.packages?.[0]?.id ?? null,
        };
      }
      if (result.conflict) {
        await data.refreshAll();
        return { ok: false, message: result.message || "可能重复，没有自动合并" };
      }
      return {
        ok: false,
        message: `服务端写入失败：${result.message || "未知错误"}。未保存，请稍后重试。`,
      };
    } catch (err) {
      return {
        ok: false,
        message: `无法连接服务端（${errText(err)}）。未保存，请稍后重试。`,
      };
    }
  }

  return {
    busyKeys,
    toast,
    dismissToast,
    notify,
    deleteShipments,
    restoreDeleted,
    markDelivered,
    completeShipment,
    undoCompleteShipment,
    confirmFulfillment,
    undoConfirmFulfillment,
    createOrder,
  };
}

export type OrderActions = ReturnType<typeof useOrderActions>;
