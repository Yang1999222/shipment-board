import { useEffect, useMemo, useState } from "react";
import { OrderAddPackagePanel } from "../components/OrderAddPackagePanel.tsx";
import { ServerTrackPanel } from "../components/ServerTrackPanel.tsx";
import { ShipmentDetailPage } from "../components/ShipmentDetailPage.tsx";
import { DeleteShipmentsDialog } from "../components/DeleteShipmentsDialog.tsx";
import { findDetailRow } from "../lib/detailNav.ts";
import { stageChipFor } from "../lib/forwardingApi.ts";
import type { OrderActions } from "../app/useOrderActions.ts";
import type { BoardDataActions } from "../queries/boardData.ts";
import type { Shipment } from "../types.ts";

/** 运单详情: one package of an order, its sibling packages and actions. */
export function DetailView({
  detailId,
  shipments,
  data,
  actions,
  onOpen,
  onRenamed,
  onBack,
  backLabel,
  backHint,
  trackProviderName,
  onOpenCalendar,
  onOpenForwarding,
  onOpenMap,
  onOpenWarehouses,
  onNewWarehouse,
  onOpenSettingsSection,
}: {
  detailId: string;
  shipments: Shipment[];
  data: BoardDataActions;
  actions: OrderActions;
  onOpen: (pageId: string) => void;
  /** 正在看的这一单编号换了（第一次填上运单号）：还是这一页，改个编号 */
  onRenamed: (from: string, to: string) => void;
  onBack: () => void;
  backLabel?: string;
  backHint?: string;
  trackProviderName?: string | null;
  /** v2.19.0 预计送达卡片「在日历中查看」 */
  onOpenCalendar?: () => void;
  /** v2.46.0 焦点卡「核实国内段单号」 */
  onOpenForwarding?: () => void;
  /** v2.22.0 收发路线「在地图上看」 */
  onOpenMap?: (packageId: string) => void;
  /** v2.52.0 收发路线「管理转运仓库」「＋ 新建自定义仓库」 */
  onOpenWarehouses?: (warehouseId: string | null) => void;
  onNewWarehouse?: () => void;
  onOpenSettingsSection?: (section: "ai" | "ailog") => void;
}) {
  const shipment = useMemo(() => findDetailRow(shipments, detailId), [shipments, detailId]);
  const pageId = shipment ? shipment.pageId || shipment.id : detailId;
  useEffect(() => {
    if (pageId !== detailId) onRenamed(detailId, pageId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只看编号变没变
  }, [pageId, detailId]);

  const siblings = useMemo(() => {
    const orderId = shipment?.serverOrderId;
    if (!orderId) return [];
    return shipments
      .filter((s) => s.serverOrderId === orderId && s.serverPackageId)
      .slice()
      .sort((a, b) => String(a.serverPackageId).localeCompare(String(b.serverPackageId)));
  }, [shipments, shipment?.serverOrderId]);

  const orderId = shipment?.serverOrderId;
  // v2.31.0 删除运单：确认后回到上一页，提示条 10 秒内可撤销。
  const [confirmDel, setConfirmDel] = useState(false);
  const [deleting, setDeleting] = useState(false);
  async function runDelete(withBill: boolean) {
    if (!shipment || deleting) return;
    setDeleting(true);
    const ok = await actions.deleteShipments([shipment], {
      withBill,
      stageLabel: (x) => stageChipFor(x, Date.now()).text.split(" · ")[0]!,
    });
    setDeleting(false);
    if (ok) {
      setConfirmDel(false);
      onBack();
    }
  }

  return (
    <>
    {confirmDel && shipment ? (
      <DeleteShipmentsDialog
        shipments={[shipment]}
        busy={deleting}
        onCancel={() => setConfirmDel(false)}
        onConfirm={({ withBill }) => void runDelete(withBill)}
      />
    ) : null}
    <ShipmentDetailPage
      onDelete={shipment?.serverOrderId ? () => setConfirmDel(true) : undefined}
      onMarkDelivered={shipment?.serverPackageId ? () => void actions.completeShipment(shipment) : undefined}
      onNotify={(text, tone) => actions.notify(text, tone)}
      shipment={shipment}
      onBack={onBack}
      backLabel={backLabel}
      backHint={backHint}
      trackProviderName={trackProviderName}
      onOpenCalendar={onOpenCalendar}
      onOpenForwarding={onOpenForwarding}
      onOpenMap={onOpenMap}
      shipments={shipments}
      onOpenWarehouses={onOpenWarehouses}
      onNewWarehouse={onNewWarehouse}
      onOpenSettingsSection={onOpenSettingsSection}
      embedded
      localPanel={shipment ? <PackagePanels shipment={shipment} data={data} onOpen={onOpen} /> : null}
      siblingPackages={siblings}
      onSelectSibling={onOpen}
      onConfirmFulfillment={shipment ? () => actions.confirmFulfillment(shipment) : undefined}
      onUndoConfirmFulfillment={
        shipment ? () => actions.undoConfirmFulfillment(shipment) : undefined
      }
      confirmingFulfillment={Boolean(orderId && actions.busyKeys.has(`fulfill:${orderId}`))}
      onOrdersChanged={() =>
        orderId ? data.patchOrders([orderId]) : data.refreshOrders()
      }
      onOrderRead={data.putOrder}
    />
    </>
  );
}

/** Track refresh for a package, or 「加包裹」 for an order without one. */
function PackagePanels({
  shipment,
  data,
  onOpen,
}: {
  shipment: Shipment;
  data: BoardDataActions;
  onOpen: (pageId: string) => void;
}) {
  if (shipment.source !== "server") return null;
  const orderId = shipment.serverOrderId;
  const packageId = shipment.serverPackageId;
  const openLinkedPackage = async (linkedPackageId: string) => {
    if (!orderId) return;
    await data.patchOrders([orderId]);
    onOpen(`server-${orderId}-${linkedPackageId}`);
  };
  // 第一个包裹：还是这一页，读到新的以后 onRenamed 会换编号，不用另开一页
  const refreshLinked = async () => {
    if (orderId) await data.patchOrders([orderId]);
  };

  if (!packageId) {
    return orderId ? (
      <OrderAddPackagePanel
        key={orderId}
        orderId={orderId}
        mode="first"
        onLinked={refreshLinked}
      />
    ) : null;
  }
  return (
    <>
      <ServerTrackPanel
        key={packageId}
        packageId={packageId}
        trackingNo={shipment.trackingNo}
        carrier={shipment.carrierName}
        status={shipment.status}
        filterTag={shipment.filterTag}
        stage={shipment.packageStage}
        lastEventAt={shipment.eventAt || null}
        onRefreshed={() => data.patchOrdersForPackage(packageId, orderId)}
        autoRefresh
      />
      {orderId ? (
        <OrderAddPackagePanel
          key={`${orderId}-another`}
          orderId={orderId}
          mode="another"
          onLinked={openLinkedPackage}
        />
      ) : null}
    </>
  );
}
