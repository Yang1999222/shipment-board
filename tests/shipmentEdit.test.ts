/** 运单详情「编辑」框的存法：哪些存了、哪些没存说得清，再点保存不重复。服务端是假的，数据是编的。 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiOrderDetail, ApiPackage } from "../src/lib/ordersApi.ts";

/** 假的服务端：一单，记下每次写。fail = 下一次写怎么坏（refuse 不收；lost 收了但回应丢了） */
const server = vi.hoisted(() => ({
  order: null as unknown as ApiOrderDetail,
  calls: [] as string[],
  fail: {} as Record<string, "refuse" | "lost" | undefined>,
  offline: false,
}));

vi.mock("../src/lib/ordersApi.ts", () => {
  const write = (name: string, apply: () => void) => {
    server.calls.push(name);
    if (server.offline) throw new TypeError("Failed to fetch");
    const how = server.fail[name];
    server.fail[name] = undefined;
    if (how === "refuse") return { ok: false, message: "写入失败" };
    apply();
    if (how === "lost") throw new TypeError("Failed to fetch");
    return { ok: true };
  };
  const pkgOf = (id: string) => server.order.packages!.find((p) => p.id === id)!;
  const copy = () => structuredClone(server.order);
  return {
    fetchServerOrderDetail: async () => {
      if (server.offline) throw new TypeError("Failed to fetch");
      return copy();
    },
    patchServerOrderFields: async (_id: string, p: Record<string, unknown>) => {
      if (!server.offline && p.expectedVersion !== server.order.rowVersion) {
        server.calls.push("订单");
        return { ok: false, conflict: "version_mismatch", message: "版本冲突" };
      }
      const r = write("订单", () => {
        if (p.itemName) server.order.items![0]!.name = String(p.itemName);
        if ("amount" in p) server.order.amount = p.amount == null ? null : `${Number(p.amount).toFixed(4)}`;
        if ("currency" in p) server.order.currency = p.currency as string | null;
        if ("expectedDeliveryDate" in p) {
          server.order.expectedDeliveryDate = p.expectedDeliveryDate as string | null;
          server.order.fieldLocks = { expectedDeliveryDate: { locked: true } };
        }
        server.order.rowVersion! += 1;
      });
      return r.ok ? { ...r, order: copy() } : r;
    },
    linkServerOrderPackage: async (_id: string, p: { trackingNo: string; carrier?: string }) => {
      const r = write("新包裹", () => {
        if (!server.order.packages!.some((x) => x.trackingNo === p.trackingNo)) server.order.packages!.push(pkg("p1", p.trackingNo, p.carrier ?? "ECMS"));
      });
      return r.ok ? { ...r, order: copy() } : r;
    },
    setServerPackageTracking: async (id: string, p: { trackingNo: string; carrier?: string }) =>
      write("单号", () => void Object.assign(pkgOf(id), { trackingNo: p.trackingNo.toUpperCase(), carrier: p.carrier || "ECMS" })),
    correctServerPackageStage: async (id: string, p: { toStage: string }) => write("状态", () => void (pkgOf(id).stage = p.toStage)),
  };
});

const { editProblem, formFrom, saveEdit } = await import("../src/lib/shipmentEdit.ts");
type State = Parameters<typeof saveEdit>[1];

const pkg = (id: string, trackingNo: string | null, carrier: string | null = null): ApiPackage => ({ id, trackingNo, carrier, stage: "in_transit", latestSummary: null, expectedDeliveryDate: null });

function start(packages: ApiPackage[], edits: Partial<State["form"]>, packageId = packages[0]?.id): { to: { orderId: string; packageId?: string }; state: State } {
  server.order = { id: "o1", platform: "样例平台", orderNo: "DEMO-1", orderedAt: null, amount: "3000.0000", currency: "JPY", expectedDeliveryDate: null, fieldLocks: null, rowVersion: 1, items: [{ id: "i1", name: "样例水杯", quantity: 1 }], packages } as unknown as ApiOrderDetail;
  const base = formFrom(server.order, packageId);
  return { to: { orderId: "o1", packageId }, state: { form: { ...base, ...edits }, base, rowVersion: 1 } };
}

beforeEach(() => {
  server.calls = [];
  server.fail = {};
  server.offline = false;
});

describe("都存上了", () => {
  it("没有包裹的单，同时改金额、第一次填运单号：两样都存，带回来的整单里已经有新包裹", async () => {
    const { to, state } = start([], { amount: "4567", trackingNo: "DEMO-0001" });
    const r = await saveEdit(to, state);
    expect(r).toMatchObject({ ok: true, text: "已保存：订单信息、运单号。", order: { amount: "4567.0000", packages: [{ id: "p1", trackingNo: "DEMO-0001" }] } });
    expect(server.calls).toEqual(["订单", "新包裹"]);
  });

  it("最后一步没带回整单的，不拿前一步的旧单充数", async () => {
    const { to, state } = start([pkg("p1", "DEMO-0001", "UPS")], { itemName: "样例改名", stage: "delivered" });
    const r = await saveEdit(to, state);
    expect(r).toEqual({ ok: true, text: "已保存：订单信息、状态。", order: undefined });
  });
});

describe("只存进去一部分", () => {
  it("说清哪些存了、哪些没存；再点保存只存剩下的", async () => {
    const { to, state } = start([pkg("p1", "DEMO-0001", "UPS")], { itemName: "样例改名", trackingNo: "DEMO-0002", stage: "delivered" });
    server.fail["单号"] = "refuse";
    const first = await saveEdit(to, state);
    expect(first).toMatchObject({ ok: false, saved: true, text: "已保存：订单信息。没存上：运单号（写入失败）。状态也还没存。再点保存只存剩下的。" });
    if (first.ok) return;
    expect(first.state.form).toMatchObject({ itemName: "样例改名", trackingNo: "DEMO-0002", stage: "delivered" });

    server.calls = [];
    expect(await saveEdit(to, first.state)).toMatchObject({ ok: true, text: "已保存：运单号、状态。" });
    expect(server.calls).toEqual(["单号", "状态"]);
  });

  it("一样都没存上：不说「已保存」", async () => {
    const { to, state } = start([pkg("p1", "DEMO-0001", "UPS")], { trackingNo: "DEMO-0002" });
    server.fail["单号"] = "refuse";
    expect(await saveEdit(to, state)).toMatchObject({ ok: false, saved: false, text: "没存上：运单号（写入失败）。" });
  });
});

describe("没收到回应", () => {
  it("其实存进去了：接着存下一步，不重复，也不报错", async () => {
    const { to, state } = start([], { itemName: "样例改名", trackingNo: "DEMO-0001" });
    server.fail["订单"] = "lost";
    server.fail["新包裹"] = "lost";
    expect(await saveEdit(to, state)).toMatchObject({ ok: true, text: "已保存：订单信息、运单号。", order: { packages: [{ trackingNo: "DEMO-0001" }] } });
    expect(server.calls).toEqual(["订单", "新包裹"]);
  });

  it("承运商留空、服务端按单号认了一个，也算存进去了", async () => {
    const { to, state } = start([pkg("p1", "DEMO-0001", "UPS")], { trackingNo: "demo-0002", carrier: "" });
    server.fail["单号"] = "lost";
    expect(await saveEdit(to, state)).toMatchObject({ ok: true });
    expect(server.calls).toEqual(["单号"]);
  });

  it("看板断了：说不确定，填的都留着；连上以后再存就行", async () => {
    const { to, state } = start([pkg("p1", "DEMO-0001", "UPS")], { itemName: "样例改名" });
    server.offline = true;
    const r = await saveEdit(to, state);
    expect(r).toMatchObject({ ok: false, saved: false, state: { form: { itemName: "样例改名" }, base: { itemName: "样例水杯" } } });
    expect(r.text).toContain("不确定");
    server.offline = false;
    expect(!r.ok && (await saveEdit(to, r.state))).toMatchObject({ ok: true, text: "已保存：订单信息。" });
  });
});

it("编辑的时候别处改过：没动过的换成最新的，自己改的留着，不用关了重开", async () => {
  const { to, state } = start([pkg("p1", "DEMO-0001", "UPS")], { itemName: "样例改名" });
  server.order.amount = "7777.0000";
  server.order.rowVersion = 2;
  const r = await saveEdit(to, state);
  expect(r).toMatchObject({ ok: false, saved: false, state: { form: { itemName: "样例改名", amount: "7777" }, rowVersion: 2 } });
  expect(r.text).toContain("刚在别处改过");
  expect(!r.ok && (await saveEdit(to, r.state))).toMatchObject({ ok: true });
  expect(server.order).toMatchObject({ amount: "7777.0000", items: [{ name: "样例改名" }] });
});

describe("框里显示什么", () => {
  it("手动定过的预计送达，再点开还是那一天，不是包裹自带的", async () => {
    const { to, state } = start([{ ...pkg("p1", "DEMO-0001"), expectedDeliveryDate: "2027-01-02" }], { eta: "2027-01-15" });
    expect(state.base.eta).toBe("2027-01-02");
    await saveEdit(to, state);
    expect(formFrom(server.order, "p1").eta).toBe("2027-01-15");
  });

  it("承运商一格里存的是运单号的，当没填", () => {
    expect(start([pkg("p1", "DEMO-0001", "DEMO-0001")], {}).state.base.carrier).toBe("");
  });

  it("没有运单号、只选了承运商：直说存不了，不说「已保存」", () => {
    const { state } = start([], { carrier: "DHL" });
    expect(editProblem(state.form, state.base)).toContain("还没有运单号");
  });
});
