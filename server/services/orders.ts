// Public surface of the orders service; implementation lives in ./orders/.
export { latestEventAtByPackageIds, listOrders, getOrder, resolveOrderRef, healthCheck, sameOrdersInLedger, sameNumberOrders, listMatchCandidates, trackingOwners, trackingText } from "./orders/queries.ts";
export type { OrderListView, TrackingOwner } from "./orders/queries.ts";
export { asFieldLocks, createOrder, applyMailExtractUpdate, patchOrderFields, setOrderRemark, setOrderFxRate, normalizeRemark, REMARK_MAX_LENGTH } from "./orders/writes.ts";
export type { CreateOrderInput, MailExtractUpdateInput, PatchOrderFieldsInput } from "./orders/writes.ts";
export { linkPackage, unlinkPackageFromOrder, appendPackageEvent, completePackage, undoCompletePackage, correctPackageStage } from "./orders/packageOps.ts";
export { undoCancel } from "./orders/mailCancel.ts";
export { refreshOrderStatus, cancelOrder, confirmOrderFulfillment, undoConfirmOrderFulfillment } from "./orders/lifecycle.ts";
