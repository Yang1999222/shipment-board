/**
 * Board data layer (方案 12 · D2): one TanStack Query cache for the API
 * health flag, the order ledger, open tasks and the review queue.
 *
 * - Caching / retry live in one place (createBoardQueryClient) instead of
 *   hand-written fetch + useState in App.tsx.
 * - After a single-order action the touched orders are patched into the
 *   cache (patchOrders, ~10 ms each) rather than refetching all of them.
 * - Everything that refreshes goes through boardDataActions(queryClient),
 *   which takes the client as an argument so it can be tested without React.
 */
import {
  QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo } from "react";
import {
  checkOrdersApiHealth,
  fetchServerOrders,
  type ApiOrder,
  type ApiOrderDetail,
} from "../lib/ordersApi.ts";
import {
  fetchOrdersById,
  mergeOrders,
  orderIdsForPackage,
  toListOrder,
} from "../lib/orderPatch.ts";
import { fetchOpenReviewItems, type ApiReviewItem } from "../lib/reviewApi.ts";
import { BOXES_KEY } from "../lib/boxesApi.ts";
import { fetchStock, fetchToday, HOME_STOCK, stockKey, TODAY_KEY, TRADE_KEY } from "../lib/stockApi.ts";
import { fetchOpenTasks, type ApiTask } from "../lib/tasksApi.ts";

export const boardKeys = {
  health: ["board", "health"] as const,
  orders: ["board", "orders"] as const,
  tasks: ["board", "tasks"] as const,
  review: ["board", "review"] as const,
  /** Ops panels (录入与运维 / 主界面同步条): read on open, not part of the board. */
  syncStatus: ["ops", "sync-status"] as const,
  mailStatus: ["ops", "mail-status"] as const,
  notionImport: ["ops", "notion-import"] as const,
  audit: ["ops", "audit"] as const,
  importBatches: ["ops", "import-batches"] as const,
  sourceRecord: (id: string) => ["ops", "source-record", id] as const,
};

export function createBoardQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // One retry with a short pause covers a restarting API without
        // hiding a real outage for long.
        retry: 1,
        retryDelay: 800,
        // The order list is ~0.3 s at 2000 orders and is kept fresh by
        // patches after each action, so do not refetch it on every focus.
        refetchOnWindowFocus: false,
        staleTime: 30_000,
      },
    },
  });
}

/**
 * Boot already knows the API answers (main.tsx asked /api/health before
 * rendering). Record that and start the three board reads at once, so the
 * page does not wait for App to mount and ask /api/health a second time.
 * 打开的是首页时，三个数和货表也先要：它们排在最前，不等整本台账算完。
 */
export function primeBoardData(qc: QueryClient, home = false): void {
  qc.setQueryData(boardKeys.health, true);
  if (home) {
    void qc.prefetchQuery({ queryKey: TODAY_KEY, queryFn: fetchToday });
    void qc.prefetchQuery({ queryKey: stockKey(HOME_STOCK), queryFn: () => fetchStock(HOME_STOCK) });
  }
  void qc.prefetchQuery({ queryKey: boardKeys.orders, queryFn: fetchServerOrders });
  void qc.prefetchQuery({ queryKey: boardKeys.tasks, queryFn: fetchOpenTasks });
  void qc.prefetchQuery({ queryKey: boardKeys.review, queryFn: fetchOpenReviewItems });
}

const NO_ORDERS: ApiOrder[] = [];
const NO_TASKS: ApiTask[] = [];
const NO_REVIEW: ApiReviewItem[] = [];

export type RefreshAfterReviewHint = {
  orderId?: string;
  ordersUnchanged?: boolean;
};

export function boardDataActions(qc: QueryClient) {
  const refetch = (queryKey: readonly unknown[]) =>
    qc.refetchQueries({ queryKey, exact: true }, { throwOnError: true });

  const refreshOrders = () => refetch(boardKeys.orders);
  const refreshTasks = () => refetch(boardKeys.tasks);
  const refreshReview = () => refetch(boardKeys.review);

  /** Refetch just these orders and swap them into the cached list. */
  async function patchOrders(orderIds: string[]) {
    if (!orderIds.length) return;
    try {
      const updates = await fetchOrdersById(orderIds);
      qc.setQueryData<ApiOrder[]>(boardKeys.orders, (prev) =>
        mergeOrders(prev ?? NO_ORDERS, updates),
      );
    } catch {
      await refreshOrders();
    }
  }

  return {
    /** 改完以后服务端带回来的整单，直接换进清单，不用再读一遍。 */
    putOrder: (order: ApiOrder) =>
      void qc.setQueryData<ApiOrder[]>(boardKeys.orders, (prev) => mergeOrders(prev ?? NO_ORDERS, [{ id: order.id, order: toListOrder(order as ApiOrderDetail) }])),
    refreshOrders,
    refreshTasks,
    refreshReview,
    /** Tasks, review queue and orders together (after sync / import). */
    refreshAll: () =>
      // 删单、恢复以后库存也跟着变；箱子里每票的状态也是
      Promise.all([refreshTasks(), refreshReview(), refreshOrders(), qc.invalidateQueries({ queryKey: TRADE_KEY }), qc.invalidateQueries({ queryKey: BOXES_KEY })]).then(
        () => undefined,
      ),
    /**
     * v3.4.0 换页时调：超过 30 秒没读过的重读一次，别的窗口改的也看得到。
     * 失败不提示，页面留着原来的内容。
     */
    async refreshStale(maxAgeMs = 30_000) {
      const old = [boardKeys.orders, boardKeys.tasks, boardKeys.review].filter((key) => {
        const s = qc.getQueryState(key);
        return s?.dataUpdatedAt && s.fetchStatus === "idle" && Date.now() - s.dataUpdatedAt > maxAgeMs;
      });
      await Promise.allSettled(old.map(refetch));
    },
    patchOrders,
    /** A package can sit in several orders (consolidation): patch them all. */
    async patchOrdersForPackage(packageId: string, fallbackOrderId?: string) {
      const ids = orderIdsForPackage(
        qc.getQueryData<ApiOrder[]>(boardKeys.orders) ?? NO_ORDERS,
        packageId,
      );
      if (!ids.length && fallbackOrderId) ids.push(fallbackOrderId);
      // 签收、撤销、查件都可能改到「在途 / 在手」和「去取件」：首页的数、库存、箱子、待办也跟着变
      void qc.invalidateQueries({ queryKey: TRADE_KEY });
      void qc.invalidateQueries({ queryKey: BOXES_KEY });
      void refreshTasks().catch(() => {});
      if (ids.length) await patchOrders(ids);
      else await refreshOrders();
    },
    /**
     * After a review action: review and tasks refresh first (small); the
     * touched order is patched; with no hint the full order list reloads in
     * the background instead of holding the button busy.
     */
    async refreshAfterReview(hint?: RefreshAfterReviewHint) {
      const jobs: Promise<unknown>[] = [refreshTasks(), refreshReview()];
      if (hint?.orderId) jobs.push(patchOrders([hint.orderId]));
      else if (!hint?.ordersUnchanged) void refreshOrders().catch(() => {});
      // 首页「要你办的」「数据整理」数的也是这些信
      void qc.invalidateQueries({ queryKey: TRADE_KEY });
      await Promise.all(jobs);
    },
    /** 「检查状态」: ask the API again; when it is back, load everything. */
    async recheckHealth(): Promise<boolean> {
      const ok = await qc.fetchQuery({
        queryKey: boardKeys.health,
        queryFn: checkOrdersApiHealth,
        staleTime: 0,
      });
      return ok;
    },
  };
}

export type BoardDataActions = ReturnType<typeof boardDataActions>;

export function useBoardData() {
  const qc = useQueryClient();
  const health = useQuery({
    queryKey: boardKeys.health,
    queryFn: checkOrdersApiHealth,
    // Only 「检查状态」 re-asks; health itself never throws (false = offline).
    staleTime: Infinity,
  });
  const apiOnline = health.data === true;
  const orders = useQuery({
    queryKey: boardKeys.orders,
    queryFn: fetchServerOrders,
    enabled: apiOnline,
  });
  const tasks = useQuery({
    queryKey: boardKeys.tasks,
    queryFn: fetchOpenTasks,
    enabled: apiOnline,
  });
  const review = useQuery({
    queryKey: boardKeys.review,
    queryFn: fetchOpenReviewItems,
    enabled: apiOnline,
  });
  const actions = useMemo(() => boardDataActions(qc), [qc]);

  const loadError =
    orders.error || tasks.error || review.error
      ? errorText(orders.error || tasks.error || review.error)
      : "";

  return {
    apiOnline,
    serverOrders: orders.data ?? NO_ORDERS,
    ordersLoaded: orders.data !== undefined,
    tasks: tasks.data ?? NO_TASKS,
    reviewItems: review.data ?? NO_REVIEW,
    loadError,
    actions,
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : "拉取服务端数据失败";
}
