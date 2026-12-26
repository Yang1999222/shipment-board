/**
 * 方案 12: the board's data layer. Actions run against a real QueryClient;
 * only the HTTP helpers are mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiOrder } from "../src/lib/ordersApi.ts";

const api = vi.hoisted(() => ({
  health: vi.fn(async () => true),
  orders: vi.fn(async (): Promise<unknown[]> => []),
  byId: vi.fn(async (ids: string[]) => ids.map((id) => ({ id, order: null as unknown }))),
  tasks: vi.fn(async (): Promise<unknown[]> => []),
  review: vi.fn(async (): Promise<unknown[]> => []),
  today: vi.fn(async () => ({ todos: [] })),
  stock: vi.fn(async () => ({ rows: [] })),
}));

vi.mock("../src/lib/ordersApi.ts", () => ({
  checkOrdersApiHealth: api.health,
  fetchServerOrders: api.orders,
}));
vi.mock("../src/lib/orderPatch.ts", async (orig) => ({
  ...(await orig<typeof import("../src/lib/orderPatch.ts")>()),
  fetchOrdersById: api.byId,
}));
vi.mock("../src/lib/tasksApi.ts", () => ({ fetchOpenTasks: api.tasks }));
vi.mock("../src/lib/stockApi.ts", async (orig) => ({
  ...(await orig<typeof import("../src/lib/stockApi.ts")>()),
  fetchToday: api.today,
  fetchStock: api.stock,
}));
vi.mock("../src/lib/reviewApi.ts", () => ({ fetchOpenReviewItems: api.review }));

const { boardDataActions, boardKeys, createBoardQueryClient, primeBoardData } = await import(
  "../src/queries/boardData.ts"
);

const order = (id: string, extra: Partial<ApiOrder> = {}) =>
  ({ id, platform: "P", orderNo: id, packages: [], ...extra }) as unknown as ApiOrder;

function setup(orders: ApiOrder[]) {
  const qc = createBoardQueryClient();
  // what useBoardData's useQuery would register
  qc.setQueryDefaults(boardKeys.orders, { queryFn: () => api.orders(), retry: false });
  qc.setQueryDefaults(boardKeys.tasks, { queryFn: () => api.tasks(), retry: false });
  qc.setQueryDefaults(boardKeys.review, { queryFn: () => api.review(), retry: false });
  qc.setQueryData(boardKeys.orders, orders);
  return { qc, data: boardDataActions(qc) };
}

describe("board data actions", () => {
  beforeEach(() => vi.clearAllMocks());

  it("patchOrders swaps the touched order in place without a full refetch", async () => {
    const { qc, data } = setup([order("a"), order("b", { status: "运输中" }), order("c")]);
    api.byId.mockResolvedValueOnce([{ id: "b", order: order("b", { status: "已签收" }) }]);
    await data.patchOrders(["b"]);
    const list = qc.getQueryData<ApiOrder[]>(boardKeys.orders)!;
    expect(list.map((o) => o.id)).toEqual(["a", "b", "c"]);
    expect(list[1]!.status).toBe("已签收");
    expect(api.orders).not.toHaveBeenCalled();
  });

  it("换页时只重读超过 30 秒没读的，失败不抛错（v3.4.0）", async () => {
    const { qc, data } = setup([order("a")]);
    qc.setQueryData(boardKeys.tasks, [], { updatedAt: Date.now() - 60_000 });
    qc.setQueryData(boardKeys.review, [], { updatedAt: Date.now() - 60_000 });
    api.review.mockRejectedValueOnce(new Error("断网"));
    await data.refreshStale();
    expect(api.orders).not.toHaveBeenCalled();
    expect(api.tasks).toHaveBeenCalledTimes(1);
    expect(api.review).toHaveBeenCalledTimes(1);
    expect(qc.getQueryData(boardKeys.review)).toEqual([]);
  });

  it("falls back to a full refetch when the patch request fails", async () => {
    const { qc, data } = setup([order("a")]);
    api.byId.mockRejectedValueOnce(new Error("offline"));
    api.orders.mockResolvedValueOnce([order("a"), order("z")]);
    await data.patchOrders(["a"]);
    expect(api.orders).toHaveBeenCalledTimes(1);
    expect(qc.getQueryData<ApiOrder[]>(boardKeys.orders)!.map((o) => o.id)).toEqual(["a", "z"]);
  });

  it("patchOrdersForPackage patches every order sharing the package", async () => {
    const shared = { id: "pkg-1" };
    const { data } = setup([
      order("a", { packages: [shared] } as Partial<ApiOrder>),
      order("b", { packages: [shared] } as Partial<ApiOrder>),
      order("c"),
    ]);
    await data.patchOrdersForPackage("pkg-1");
    expect(api.byId).toHaveBeenCalledWith(["a", "b"]);
  });

  it("refreshAfterReview with ordersUnchanged leaves orders alone", async () => {
    const { data } = setup([order("a")]);
    await data.refreshAfterReview({ ordersUnchanged: true });
    expect(api.orders).not.toHaveBeenCalled();
    expect(api.byId).not.toHaveBeenCalled();
  });

  it("recheckHealth asks the API again even when a value is cached", async () => {
    const { qc, data } = setup([]);
    qc.setQueryData(boardKeys.health, false);
    api.health.mockResolvedValueOnce(true);
    expect(await data.recheckHealth()).toBe(true);
    expect(api.health).toHaveBeenCalledTimes(1);
  });

  it("uses one retry and no refetch on window focus", () => {
    const qc = createBoardQueryClient();
    const q = qc.getDefaultOptions().queries!;
    expect(q.retry).toBe(1);
    expect(q.refetchOnWindowFocus).toBe(false);
  });
});

describe("primeBoardData (启动时直接开始读订单)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("marks the API online and starts the three board reads without a second health check", async () => {
    const qc = createBoardQueryClient();
    api.orders.mockResolvedValueOnce([order("a")]);
    primeBoardData(qc);
    expect(qc.getQueryData(boardKeys.health)).toBe(true);
    await vi.waitFor(() => expect(qc.getQueryData(boardKeys.orders)).toHaveLength(1));
    expect(api.orders).toHaveBeenCalledTimes(1);
    expect(api.tasks).toHaveBeenCalledTimes(1);
    expect(api.review).toHaveBeenCalledTimes(1);
    expect(api.health).not.toHaveBeenCalled();
  });

  it("打开的是首页：三个数和货表排在整本台账前面要，key 和首页用的一样；别的页面不要", async () => {
    const { HOME_STOCK, stockKey, TODAY_KEY } = await import("../src/lib/stockApi.ts");
    const qc = createBoardQueryClient();
    primeBoardData(qc, true);
    await vi.waitFor(() => expect(qc.getQueryData(stockKey({ status: "instock", page: 1, size: 20 }))).toBeDefined());
    expect(qc.getQueryData(TODAY_KEY)).toEqual({ todos: [] });
    expect(api.stock).toHaveBeenCalledExactlyOnceWith(HOME_STOCK);
    expect(api.stock.mock.invocationCallOrder[0]).toBeLessThan(api.orders.mock.invocationCallOrder[0]!);
    vi.clearAllMocks();
    primeBoardData(createBoardQueryClient());
    expect(api.orders).toHaveBeenCalledTimes(1);
    expect([api.today.mock.calls.length, api.stock.mock.calls.length]).toEqual([0, 0]);
  });
});
