/** v3.1 卖出表格导入的规则：认列、丢掉买家资料、读单号和金额、状态归类、每一笔怎么记。 */
import { describe, expect, it } from "vitest";
import type { ImportRow } from "../../shared/contracts/stock.ts";
import {
  classifyStatus, cleanCell, guessMapping, isPrivateHeader, planSalesImport, readMoney, readOrderNo, readSalesSheet, readTime, shanghaiDayOf, toImportRows, toPreview,
  type ImportSale, type ImportUnit, type PlanInput,
} from "../../shared/domain/salesImport.ts";

const NOW = Date.parse("2026-12-22T10:00:00+08:00");
let n = 0;
const unit = (sku: string | null, o: Partial<ImportUnit> = {}): ImportUnit => ({ id: o.id ?? `u${++n}`, name: "Acme 杯子", sku, saleState: "listed", surplus: false, needsCheck: false, receivedAt: "2026-06-01T00:00:00.000Z", orderedDay: "2026-05-01", seq: 1, ...o });
const row = (no: string, o: Partial<ImportRow> = {}): ImportRow => ({ row: o.row ?? ++n, externalOrderNo: no, price: "100", sku: "JP2612-001", status: "买家已付款", soldAt: "2026-12-20 09:30:00", ...o });
const sale = (no: string, o: Partial<ImportSale> = {}): ImportSale => ({ id: `s-${no}`, externalOrderNo: no, status: "expected", price: "100.00", platformFee: "0.60", shipped: false, unitIds: [], seen: { price: 10000, fee: 60, byRate: true }, ...o });
const plan = (o: Partial<PlanInput>) => planSalesImport({ rows: [], feeRate: "0.6", units: [], sales: [], now: NOW, ...o });
const one = (o: Partial<PlanInput>) => {
  const lines = plan(o);
  expect(lines).toHaveLength(1);
  return lines[0]!;
};

describe("认列", () => {
  it("淘宝、京东、通用的常见叫法都能猜；存过的优先，存成空的就是不用", () => {
    expect(guessMapping(["订单编号", "买家会员名", "买家实际支付金额", "订单状态", "订单付款时间", "宝贝标题", "宝贝总数量", "商家编码"])).toEqual({
      externalOrderNo: "订单编号", price: "买家实际支付金额", status: "订单状态", soldAt: "订单付款时间", title: "宝贝标题", quantity: "宝贝总数量", sku: "商家编码",
    });
    expect(guessMapping(["订单号", "商品名称", "订购数量", "应付金额", "货号", "下单时间", "订单状态", "佣金"], {}, "京东")).toEqual({
      externalOrderNo: "订单号", title: "商品名称", quantity: "订购数量", price: "应付金额", sku: "货号", soldAt: "下单时间", status: "订单状态", platformFee: "佣金",
    });
    expect(guessMapping(["单据", "钱", "手续费"], { externalOrderNo: "单据", price: "钱", platformFee: "" })).toEqual({ externalOrderNo: "单据", price: "钱", platformFee: "" });
    expect(guessMapping(["Order No.", "Amount", "SKU", "Status"])).toEqual({ externalOrderNo: "Order No.", price: "Amount", sku: "SKU", status: "Status" });
  });

  it("单价、退款、子订单、发货时间不会被当成要找的列", () => {
    expect(guessMapping(["子订单编号", "商品单价", "退款金额", "退款状态", "发货时间", "支付宝交易号", "运费"])).toEqual({});
    expect(guessMapping(["商家编码（SKU）", "买家实际支付金额(元)"])).toEqual({ sku: "商家编码（SKU）", price: "买家实际支付金额(元)" });
  });

  it("买家资料整列丢掉，读完就不在了；带「买家」的金额和时间留着", () => {
    for (const h of ["收货人姓名", "联系手机", "收货地址", "买家会员名", "买家支付宝账号", "旺旺", "下单帐号", "买家留言", "订单备注", "客户姓名", "省", "Receiver Phone", "Buyer Name"]) expect(isPrivateHeader(h), h).toBe(true);
    for (const h of ["买家实际支付金额", "买家应付货款", "买家付款时间", "商品名称", "商家编码", "订单状态", "Paid Amount"]) expect(isPrivateHeader(h), h).toBe(false);
    const sheet = readSalesSheet([["12 月订单"], ["订单编号", "收货人姓名", "联系手机", "实付金额", "随便一列"], ["=\"1234567890\"", "DEMO 甲", "DEMO-PHONE", "¥99.00", "x"], ["", "", "", "", ""]])!;
    expect(sheet).toMatchObject({ headers: ["订单编号", "实付金额", "随便一列"], firstRow: 3, dropped: 2 });
    expect(JSON.stringify(sheet)).not.toMatch(/DEMO/);
    const rows = toImportRows(sheet, guessMapping(sheet.headers));
    expect(rows).toEqual([{ row: 3, externalOrderNo: "1234567890", price: "¥99.00" }]);
  });

  it("没有表头的文件不把长数字显示成列名；重名的列分得开", () => {
    expect(readSalesSheet([["1234567890123", "ok", "ok"]])!.headers).toEqual(["第 1 列", "ok", "ok（第 3 列）"]);
    expect(readSalesSheet([])).toBeNull();
  });
});

describe("读一格", () => {
  it("订单号：=\"…\"、制表符、单引号都能还原；科学计数法判无效并说明怎么避免", () => {
    for (const raw of ['="1234567890123456789"', "\t1234567890123456789\t", "'1234567890123456789", "‘1234567890123456789’", "=1234567890123456789", " 1234567890123456789 "]) expect(readOrderNo(raw).no, raw).toBe("1234567890123456789");
    expect(readOrderNo("1.23456789012E11").no).toBe("123456789012");
    expect(readOrderNo("123456789012.0").no).toBe("123456789012");
    for (const raw of ["1.23457E+17", "1.2345678901234568E+18", "1.23457e+11"]) {
      expect(readOrderNo(raw).no, raw).toBeNull();
      expect(readOrderNo(raw).problem).toMatch(/Excel.*重新从平台导出.*文本/);
    }
    expect(readOrderNo("").problem).toContain("没有订单号");
    expect(readOrderNo("合计").problem).toContain("不像订单号");
  });

  it("金额和时间：读不出就是读不出，不当 0、不当今天", () => {
    expect(["¥1,234.50", "￥ 99", "88元", "0", "-1.2", "12.345"].map(readMoney)).toEqual([123450, 9900, 8800, 0, -120, 1235]);
    expect(["", "-", "--", "无"].map(readMoney)).toEqual([null, null, null, null]);
    expect(["$12", "abc", "12,5", "10+2"].map(readMoney)).toEqual([undefined, undefined, undefined, undefined]);
    const day = (s: string) => shanghaiDayOf(readTime(s)!);
    expect(["2026-12-20 23:59:59", "2026/12/20", "2026年12月20日 08时05分", "20261220", "2026-12-20T16:00:00Z", "46376.5"].map(day)).toEqual(["2026-12-20", "2026-12-20", "2026-12-20", "2026-12-20", "2026-12-21", "2026-12-20"]);
    expect(["12/21/2026", "昨天", "2026-02-31", "2026-13-01"].map(readTime)).toEqual([undefined, undefined, undefined, undefined]);
    expect(cleanCell('="a""b"')).toBe('a"b');
  });

  it("订单状态归类；没把握的不猜", () => {
    const cases: Record<string, string[]> = {
      unpaid: ["等待买家付款", "待付款", "未付款", "等待付款"],
      paid: ["买家已付款,等待卖家发货", "买家已付款，等待卖家发货", "待发货", "等待出库", "已付款", "未发货", "卖家部分发货", "Paid"],
      shipped: ["卖家已发货,等待买家确认", "已发货", "待收货", "等待确认收货", "已出库", "运输中", "已签收"],
      success: ["交易成功", "已完成", "完成", "待评价", "Completed"],
      closed: ["交易关闭", "已取消", "已取消（未付款）", "超时未付款关闭", "Cancelled"],
      refunded: ["退款成功", "已退款", "已退货", "全额退款", "Refunded"],
      refunding: ["退款中", "申请退款", "退款处理中", "售后处理中"],
      unknown: ["", "部分退款", "退款关闭", "售后完成", "申请取消", "暂停", "随便写的"],
    };
    for (const [want, list] of Object.entries(cases)) for (const s of list) expect(classifyStatus(s), s).toBe(want);
  });
});

describe("新的订单", () => {
  it("先进先出：先到手的先卖，路上的排后面；同时到手的先买先卖；一件不配给两笔", () => {
    const units = [
      unit("JP2612-001", { id: "路上", receivedAt: null, orderedDay: "2026-01-01" }),
      unit("JP2612-001", { id: "后到", receivedAt: "2026-07-01T00:00:00.000Z" }),
      unit("JP2612-001", { id: "先到第二件", seq: 2 }),
      unit("JP2612-001", { id: "先到第一件", seq: 1, saleState: "unlisted" }),
      unit("JP2612-001", { id: "卖了", receivedAt: "2026-01-01T00:00:00.000Z", saleState: "sold" }),
      unit("JP2612-001", { id: "出库了", receivedAt: "2026-01-01T00:00:00.000Z", saleState: "written_off" }),
      unit("JP2612-001", { id: "多出来的", receivedAt: "2026-01-01T00:00:00.000Z", surplus: true }),
    ];
    // 表格新的在前，但早成交的先配
    const lines = plan({ units, rows: [row("1003", { soldAt: "2026-12-21", quantity: "2" }), row("1002", { soldAt: "2026-12-20" }), row("1001", { soldAt: "2026-12-19", sku: " jp2612—001 " })] });
    expect(lines.map((l) => [l.externalOrderNo, l.action, l.units.map((u) => u.id)])).toEqual([["1003", "create", ["后到", "路上"]], ["1002", "create", ["先到第二件"]], ["1001", "create", ["先到第一件"]]]);
  });

  it("数量不够、编码找不到、没有编码：列出来手选，写缺几件", () => {
    const units = [unit("JP2612-001", { id: "a" })];
    const lines = plan({ units, rows: [row("1001", { quantity: "3" }), row("1002", { sku: "XX-9" }), row("1003", { sku: undefined, quantity: "2件" }), row("1004", { sku: "-" })] });
    expect(lines.map((l) => [l.action, l.need, l.units.length])).toEqual([["unmatched", 2, 1], ["unmatched", 1, 0], ["unmatched", 2, 0], ["unmatched", 1, 0]]);
    expect(lines.map((l) => l.reason)).toEqual([expect.stringContaining("还缺 2 件"), expect.stringContaining("没有编码「XX-9」"), expect.stringContaining("没有商家编码"), expect.stringContaining("没有商家编码")]);
    expect(lines.every((l) => l.steps.length === 0)).toBe(true);
  });

  it("手选：占住的件不会再自动配给别人；卖掉的、重复的、不够的都说明，不悄悄换一件", () => {
    const units = [unit("JP2612-001", { id: "a" }), unit("JP2612-001", { id: "b", receivedAt: "2026-08-01T00:00:00.000Z" }), unit(null, { id: "c" }), unit(null, { id: "x", name: "Acme 笔", saleState: "sold" })];
    const ok = plan({ units, rows: [row("1001"), row("1002", { sku: "" })], choices: new Map([["1002", ["a"]]]) });
    expect(ok.map((l) => [l.action, l.units[0]!.id])).toEqual([["create", "b"], ["create", "a"]]);
    expect(ok[1]!.reason).toContain("按你选的 1 件");
    const bad = plan({ units, rows: [row("1001"), row("1002", { sku: "" }), row("1003", { sku: "", quantity: "2" })], choices: new Map([["1001", ["x"]], ["1002", ["c"]], ["1003", ["c"]]]) });
    expect(bad.map((l) => [l.action, l.choiceFailed, l.units.length])).toEqual([["unmatched", true, 0], ["create", false, 1], ["unmatched", true, 0]]);
    expect(bad[0]!.reason).toContain("「Acme 笔」已经在别处卖出了");
    expect(bad[2]!.reason).toContain("已经配给订单 1002");
    // 一个链接卖一套：可以比表格写的多选
    expect(one({ units, rows: [row("1001", { sku: "" })], choices: new Map([["1001", ["a", "c"]]]) })).toMatchObject({ action: "create", reason: expect.stringContaining("表格写 1 件，你选了 2 件") });
  });

  it("一单几行有对上的有没编码的：对上的先配好，只缺剩下的；带全部件或只带缺的都行", () => {
    const units = [unit("JP2612-001", { id: "a" }), unit(null, { id: "c" })];
    const rows = [row("1001", { title: "Acme 杯子" }), row("1001", { sku: "", title: "Acme 笔" })];
    expect(one({ units, rows })).toMatchObject({ action: "unmatched", need: 1, units: [{ id: "a" }], title: "Acme 杯子 等 2 种" });
    for (const pick of [["a", "c"], ["c"]]) expect(one({ units, rows, choices: new Map([["1001", pick]]) }).units.map((u) => u.id).sort()).toEqual(["a", "c"]);
  });

  it("状态决定记到哪一步；没付款、关闭、退款中的不记", () => {
    const units = Array.from({ length: 9 }, () => unit("JP2612-001"));
    const step = (status: string | undefined) => {
      const l = one({ units, rows: [row("1001", { status })] });
      const s = l.steps[0];
      return [l.action, s?.kind === "create" ? s.status : null, s?.kind === "create" ? s.shippedDay : null];
    };
    expect(step("买家已付款")).toEqual(["create", "expected", null]);
    expect(step("已发货")).toEqual(["create", "expected", "2026-12-20"]);
    expect(step("交易成功")).toEqual(["create", "realized", "2026-12-20"]);
    expect(step(undefined)).toEqual(["create", "expected", null]);
    for (const s of ["等待买家付款", "交易关闭", "退款成功", "退款中"]) expect(step(s)[0], s).toBe("skip");
    expect(one({ units, rows: [row("1001", { status: "奇怪的状态" })] })).toMatchObject({ action: "invalid", reason: expect.stringContaining("看不懂订单状态「奇怪的状态」") });
  });

  it("无效的行说清楚：单号、价格、日期、数量", () => {
    const units = [unit("JP2612-001")];
    const why = (o: Partial<ImportRow>, no = "1001") => {
      const l = one({ units, rows: [row(no, o)] });
      expect(l.action).toBe("invalid");
      return l.reason;
    };
    expect(why({}, "")).toContain("没有订单号");
    expect(why({}, "1.23457E+17")).toContain("Excel");
    expect(why({ price: "abc" })).toContain("成交价「abc」读不出来");
    expect(why({ price: "" })).toBe("没有成交价");
    expect(why({ price: "-5" })).toContain("读不出来");
    expect(why({ platformFee: "?" })).toContain("手续费");
    expect(why({ soldAt: "昨天" })).toContain("成交时间「昨天」读不出来");
    expect(why({ soldAt: "" })).toBe("没有成交时间");
    expect(why({ soldAt: "2026-12-23" })).toContain("比今天还晚");
    expect(why({ quantity: "0" })).toContain("数量");
  });

  it("几个长单号都以一串 0 结尾：是 Excel 改过的，全部无效；只有一个时提醒", () => {
    const units = [unit("JP2612-001"), unit("JP2612-001")];
    const cut = plan({ units, rows: [row("1234567890123450000"), row("1234567890123460000")] });
    expect(cut.map((l) => l.action)).toEqual(["invalid", "invalid"]);
    expect(plan({ units, rows: [row("1234567890123450000"), row("1234567890123456789")] })[0]).toMatchObject({ action: "create", reason: expect.stringContaining("后几位都是 0") });
  });

  it("手续费：表格有就用（负数当扣费）；没有按费率；没设费率按 0 并提醒", () => {
    const units = [unit("JP2612-001")];
    expect(one({ units, rows: [row("1001", { platformFee: "-1.20" })] })).toMatchObject({ platformFee: "1.20" });
    expect(one({ units, rows: [row("1001")] })).toMatchObject({ platformFee: "0.60" });
    const none = one({ units, feeRate: null, rows: [row("1001")] });
    expect(none).toMatchObject({ platformFee: "0.00", reason: expect.stringContaining("没设费率，手续费按 0 记") });
    expect(one({ units, feeRate: "0", rows: [row("1001")] }).reason).not.toContain("没设费率");
  });

  it("单号在别的渠道记过：多半选错了渠道，不记", () => {
    expect(one({ units: [unit("JP2612-001")], rows: [row("1001")], elsewhere: new Map([["1001", "淘宝"]]) })).toMatchObject({ action: "invalid", reason: expect.stringContaining("「淘宝」") });
  });
});

describe("一单几行的金额", () => {
  const units = () => Array.from({ length: 9 }, () => unit("JP2612-001"));
  const price = (...lists: string[][]) => plan({ units: units(), rows: lists.flatMap((ps, i) => ps.map((p) => row(`100${i + 1}`, { price: p }))) }).map((l) => [l.price, /核对/.test(l.reason)]);
  it("每行都一样：当整单金额只算一次并提示核对；只写在第一行：就是它", () => {
    expect(price(["100", "100"])).toEqual([["100.00", true]]);
    expect(price(["100", "", ""])).toEqual([["100.00", false]]);
  });
  it("数不一样：按行相加，算到分", () => {
    expect(price(["0.1", "0.2"])).toEqual([["0.30", false]]);
  });
  it("文件里有一单几行不一样，说明这一列按行写，别的单也按行相加", () => {
    expect(price(["60", "40"], ["50", "50"])).toEqual([["100.00", false], ["100.00", false]]);
  });
  it("手续费单独判断", () => {
    const l = one({ units: units(), rows: [row("1001", { price: "60", platformFee: "2" }), row("1001", { price: "40", platformFee: "2" })] });
    expect(l).toMatchObject({ price: "100.00", platformFee: "2.00" });
  });
  it("同一单几行状态不一样：没走完的算没走完；有退有不退的交给人", () => {
    expect(one({ units: units(), rows: [row("1001", { status: "交易成功" }), row("1001", { status: "已发货" })] }).steps[0]).toMatchObject({ status: "expected", shippedDay: "2026-12-20" });
    expect(one({ units: units(), rows: [row("1001", { status: "交易成功" }), row("1001", { status: "退款成功" })] })).toMatchObject({ action: "invalid", reason: expect.stringContaining("手动处理") });
  });
});

describe("再次导入 = 更新", () => {
  const again = (status: string, s: Partial<ImportSale> = {}, r: Partial<ImportRow> = {}, more: Partial<PlanInput> = {}) => one({ rows: [row("1001", { status, ...r })], sales: [sale("1001", s)], ...more });
  const kinds = (l: { steps: { kind: string }[] }) => l.steps.map((s) => s.kind);

  it("往前走：已发货、交易成功；没变化就跳过；不需要再有库存", () => {
    expect(again("买家已付款")).toMatchObject({ action: "skip", reason: "已经是最新", saleId: "s-1001" });
    expect(kinds(again("已发货"))).toEqual(["ship"]);
    expect(kinds(again("已发货", { shipped: true }))).toEqual([]);
    expect(kinds(again("交易成功", { shipped: true }))).toEqual(["realize"]);
    expect(kinds(again("交易成功"))).toEqual(["realize"]);
    expect(again("交易成功", { shipped: true, status: "realized" }).action).toBe("skip");
  });

  it("关闭 / 退款：没发货的取消；发过货的等确认，勾了「货已收到」才记退货", () => {
    for (const s of ["交易关闭", "退款成功"]) expect(kinds(again(s, {}, { price: "" }))).toEqual(["cancel"]);
    const wait = again("退款成功", { shipped: true }, { platformFee: "0" });
    expect(wait).toMatchObject({ action: "confirm_return", steps: [] });
    expect(again("退款成功", { shipped: true }, { platformFee: "0" }, { returns: new Set(["1001"]) }).steps).toEqual([{ kind: "return", platformFee: "0.00" }]);
    expect(again("退款成功", { shipped: true, status: "realized" }).action).toBe("confirm_return");
    expect(again("退款中", { shipped: true }).action).toBe("skip");
  });

  it("已退货、已取消的不倒回去；看板已经走到前面的也不退回", () => {
    for (const status of ["returned", "cancelled"] as const) for (const s of ["买家已付款", "交易成功", "退款成功"]) expect(again(s, { status, shipped: status === "returned" }), `${status} ${s}`).toMatchObject({ action: "skip", steps: [] });
    expect(again("买家已付款", { status: "realized", shipped: true }).action).toBe("skip");
    expect(again("等待买家付款")).toMatchObject({ action: "skip", reason: expect.stringContaining("请核对") });
  });

  it("金额变了就更新；手续费按费率算的跟着重算，只改费率不回头改旧单", () => {
    const l = again("买家已付款", {}, { price: "80" });
    expect(l).toMatchObject({ action: "update", price: "80.00", platformFee: "0.48", steps: [{ kind: "patch", price: "80.00", platformFee: "0.48" }] });
    expect(l.reason).toContain("成交价 100.00 → 80.00");
    expect(again("买家已付款", {}, { platformFee: "3" }).steps).toEqual([{ kind: "patch", platformFee: "3.00" }]);
    expect(again("买家已付款", {}, {}, { feeRate: "5" }).action).toBe("skip");
    expect(kinds(again("交易成功", {}, { price: "80" }))).toEqual(["patch", "realize"]);
  });

  it("人手改过的金额不覆盖：表格没变就不吭声，表格变了说一声；状态照常走", () => {
    const mine = { price: "90.00", platformFee: "2.00" };
    expect(again("买家已付款", mine)).toMatchObject({ action: "skip", reason: "已经是最新", price: "90.00" });
    const l = again("交易成功", mine, { price: "80", platformFee: "1" });
    expect(kinds(l)).toEqual(["realize"]);
    expect(l.reason).toContain("成交价在看板里是手动填的 90.00，表格是 80.00，没有动");
    expect(l.reason).toContain("手续费在看板里是手动填的 2.00");
    // 手动记的卖出（从没导入过）也一样
    expect(again("已发货", { ...mine, seen: null })).toMatchObject({ steps: [{ kind: "ship" }], seen: { price: 10000 } });
  });
});

it("给页面的预览不带内部字段，件数按类别数好", () => {
  const p = toPreview(plan({ units: [unit("JP2612-001")], rows: [row("1001"), row("1002"), row("")] }));
  expect(p.counts).toEqual({ create: 1, update: 0, skip: 0, confirm_same: 0, confirm_return: 0, unmatched: 1, invalid: 1 });
  expect(Object.keys(p.lines[0]!).sort()).toEqual(["action", "externalOrderNo", "need", "platformFee", "price", "reason", "rows", "saleId", "soldDay", "statusText", "title", "units"]);
});
