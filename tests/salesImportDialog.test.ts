/** v3.1 导入卖出表格的页面和浏览器端：读文件（GBK / XLSX）、买家资料不出浏览器、每一步显示什么、提交时带什么。 */
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImportLine, ImportPreview, SalesChannelView } from "../shared/contracts/stock.ts";
import { guessMapping, toImportRows, toPreview, type ImportCommitResult } from "../shared/domain/salesImport.ts";
import { SalesChannelsSettings } from "../src/components/SalesChannelsSettings.tsx";
import { ImportColumnsStep, ImportFileStep, ImportPreviewStep, SalesImportDialog, UnitPicker } from "../src/components/SalesImportDialog.tsx";
import { SALES_CHANNELS_KEY } from "../src/lib/salesChannelsApi.ts";
import { commitSalesImport, ImportError, loadListedUnits, previewSalesImport, readSalesFile, readyWork, resultText, startPicks, usedUnits } from "../src/lib/salesImportApi.ts";

const channel = (o: Partial<SalesChannelView> = {}): SalesChannelView => ({ id: "c1", name: "淘宝", feeRate: "0.6", hasSkuField: true, importMapping: {}, disabled: false, ...o });
const line = (no: string, o: Partial<ImportLine> = {}): ImportLine => ({ externalOrderNo: no, rows: [2], action: "create", reason: "编码对上 1 件", title: "Acme 杯子", price: "100.00", platformFee: "0.60", soldDay: "2026-12-01", statusText: "买家已付款", saleId: null, units: [{ id: `u-${no}`, name: "Acme 杯子", sku: "JP2612-001" }], need: 0, ...o });
const previewOf = (...lines: ImportLine[]): ImportPreview => toPreview(lines.map((l) => ({ ...l, steps: [], choiceFailed: false, seen: null })));

function html(el: ReactElement, channels: SalesChannelView[] = [channel()], units?: { units: object[]; total: number }) {
  const qc = new QueryClient();
  qc.setQueryData(SALES_CHANNELS_KEY, channels);
  if (units) qc.setQueryData(["sales-import-units", "", false], units);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, el));
}
const nothing = () => {};

/** Node 不会写 GBK：把 GB18030 双字节区解一遍，反过来查。 */
function gbk(text: string): Uint8Array<ArrayBuffer> {
  const dec = new TextDecoder("gb18030");
  const table = new Map<string, [number, number]>();
  for (let a = 0x81; a <= 0xfe; a++) for (let b = 0x40; b <= 0xfe; b++) if (b !== 0x7f) table.set(dec.decode(new Uint8Array([a, b])), [a, b]);
  return new Uint8Array([...text].flatMap((c) => (c.charCodeAt(0) < 0x80 ? [c.charCodeAt(0)] : table.get(c)!)));
}

/** 最小的 xlsx（不压缩的 zip，一张表，全是内联文字或数字）。 */
function xlsx(rows: (string | number)[][]): Uint8Array<ArrayBuffer> {
  const cell = (v: string | number, r: number, c: number) => {
    const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
    return typeof v === "number" ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
  };
  const xml = `<worksheet><sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r.map((v, c) => cell(v, i, c)).join("")}</row>`).join("")}</sheetData></worksheet>`;
  const name = Buffer.from("xl/worksheets/sheet1.xml");
  const data = Buffer.from(xml);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const dir = Buffer.alloc(46);
  dir.writeUInt32LE(0x02014b50, 0);
  dir.writeUInt32LE(data.length, 20);
  dir.writeUInt32LE(data.length, 24);
  dir.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(dir.length + name.length, 12);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return new Uint8Array(Buffer.concat([local, name, data, dir, name, end]));
}

afterEach(() => vi.unstubAllGlobals());

describe("读文件", () => {
  const HEAD = "订单编号,买家会员名,收货人姓名,联系手机,收货地址,买家实际支付金额,订单状态,订单付款时间,宝贝标题,商家编码";
  const ROW = '"=""1234567890123456789""",DEMO-NICK,DEMO-NAME,DEMO-PHONE,DEMO-ADDR,99.00,买家已付款,2026-12-01 10:00:00,Acme 杯子,JP2612-001';

  it("GBK 的 CSV：中文认得，长单号完整；买家资料那几列读完就没了", async () => {
    const sheet = await readSalesFile(new File([gbk(`${HEAD}\r\n${ROW}\r\n`)], "DEMO.csv"), channel());
    expect(sheet).toMatchObject({ headers: ["订单编号", "买家实际支付金额", "订单状态", "订单付款时间", "宝贝标题", "商家编码"], dropped: 4 });
    expect(JSON.stringify(sheet)).not.toContain("DEMO-");
    expect(toImportRows(sheet, guessMapping(sheet.headers))).toEqual([
      { row: 2, externalOrderNo: "1234567890123456789", price: "99.00", status: "买家已付款", soldAt: "2026-12-01 10:00:00", title: "Acme 杯子", sku: "JP2612-001" },
    ]);
  });

  it("XLSX：前面有说明行也找得到表头；数字、日期序号照样读", async () => {
    const sheet = await readSalesFile(new File([xlsx([["京东订单"], ["订单号", "客户姓名", "商品名称", "订购数量", "应付金额", "下单时间"], [123456789012, "DEMO-NAME", "Acme 灯", 2, 88.5, 46357.5]])], "DEMO.xlsx"), channel({ name: "京东" }));
    expect(sheet).toMatchObject({ firstRow: 3, dropped: 1 });
    expect(toImportRows(sheet, guessMapping(sheet.headers, {}, "京东"))).toEqual([{ row: 3, externalOrderNo: "123456789012", title: "Acme 灯", quantity: "2", price: "88.5", soldAt: "46357.5" }]);
  });

  it("只有表头、旧版 .xls 都说明原因", async () => {
    await expect(readSalesFile(new File([HEAD], "DEMO.csv"), channel())).rejects.toThrow("只有表头");
    await expect(readSalesFile(new File(["x"], "DEMO.xls"), channel())).rejects.toThrow("另存为");
  });

  it("发给服务器的只有对应上的几列：没选的列、买家资料都不在里面", async () => {
    const sent: { url: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      sent.push({ url, body: String(init?.body) });
      return new Response(JSON.stringify({ ...previewOf(line("1")), batchId: "b", returned: 0 }));
    });
    const sheet = await readSalesFile(new File([`${HEAD},随便一列\n${ROW},OTHER-COLUMN\n`], "DEMO.csv"), channel());
    const rows = toImportRows(sheet, guessMapping(sheet.headers));
    await previewSalesImport({ channelId: "c1", rows });
    await commitSalesImport({ channelId: "c1", fileName: "DEMO.csv", rows, choices: {}, returns: [] });
    expect(sent.map((s) => s.url)).toEqual(["/api/sales/import/preview", "/api/sales/import/commit"]);
    for (const s of sent) {
      expect(s.body).toContain("1234567890123456789");
      expect(s.body).not.toMatch(/DEMO-(NICK|NAME|PHONE|ADDR)|OTHER-COLUMN/);
    }
  });

  it("库存变了：错误里带着最新预览；断网提示可以放心再交一次", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ok: false, code: "stock_changed", message: "库存变了", preview: previewOf(line("1")) }), { status: 409 }));
    const body = { channelId: "c1", rows: [], choices: {}, returns: [] };
    const err = await commitSalesImport(body).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ImportError);
    expect(err).toMatchObject({ message: "库存变了", preview: { lines: [{ externalOrderNo: "1" }] } });
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("x")));
    await expect(commitSalesImport(body)).rejects.toThrow("不会重复记");
  });

  it("手选件默认找已上架的，订单已取消的那种多余件不列", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ ok: true, units: [{ id: "a", name: "Acme", surplus: false }, { id: "b", name: "Acme", surplus: true }], total: 2 }));
    });
    expect((await loadListedUnits({ q: "杯", unlisted: false })).units.map((u) => u.id)).toEqual(["a"]);
    await loadListedUnits({ q: "", unlisted: true });
    expect(urls[0]).toContain("/api/stock?status=listed");
    expect(urls[1]).toContain("status=instock");
  });
});

describe("提交时带什么", () => {
  const p = previewOf(
    line("1"),
    line("2", { action: "unmatched", need: 1, units: [{ id: "half", name: "Acme", sku: null }] }),
    line("3", { action: "unmatched", need: 1, units: [] }),
    line("4", { action: "update", units: [] }),
    line("5", { action: "confirm_return", units: [] }),
    line("6", { action: "skip", units: [] }),
  );
  const pick = { id: "p", name: "Acme 笔", sku: null };

  it("自动配好的件也带上；手选没选够的不带；退货勾了才算", () => {
    expect(startPicks(p)).toEqual({ 2: [{ id: "half", name: "Acme", sku: null }], 3: [] });
    expect(readyWork(p, startPicks(p), new Set())).toEqual({ choices: { 1: ["u-1"] }, create: 1, update: 1, returns: 0, waiting: 2 });
    const picks = { ...startPicks(p), 3: [pick] };
    expect(readyWork(p, picks, new Set(["5"]))).toEqual({ choices: { 1: ["u-1"], 3: ["p"] }, create: 2, update: 1, returns: 1, waiting: 1 });
    expect([...usedUnits(p, picks)].sort()).toEqual(["half", "p", "u-1"]);
  });

  it("结果说清楚记了几笔、剩下的为什么没记", () => {
    const r: ImportCommitResult = { ...p, batchId: "b", returned: 0 };
    expect(resultText(r)).toEqual(["新记 1 笔，更新 1 笔。", expect.stringContaining("2 笔没选是哪件"), expect.stringContaining("1 笔退款还没确认"), expect.stringContaining("1 笔跳过")]);
    expect(resultText({ ...previewOf(line("6", { action: "skip" })), batchId: "b", returned: 0 })[0]).toContain("都已经是最新");
  });
});

describe("页面", () => {
  it("没打开时什么都不渲染；打开后先选渠道和文件，停用的渠道不出现", () => {
    expect(html(createElement(SalesImportDialog, { open: false, onClose: nothing }))).toBe("");
    const out = html(createElement(SalesImportDialog, { open: true, onClose: nothing }), [channel(), channel({ id: "c2", name: "京东", disabled: true })]);
    expect(out).toContain("淘宝");
    expect(out).not.toContain("京东");
    expect(out).toContain("1.23457E+17");
    expect(out).toContain("买家的姓名、电话、地址不会显示");
    expect(out).toMatch(/disabled=""[^>]*>下一步/);
  });

  it("渠道没设费率会提醒", () => {
    const props = { channels: [channel({ feeRate: null })], onChannel: nothing, file: null, onFile: nothing };
    expect(html(createElement(ImportFileStep, { ...props, channel: channel({ feeRate: null }) }))).toContain("没设费率，手续费按 0 记，记得改");
    expect(html(createElement(ImportFileStep, { ...props, channel: channel({ feeRate: "0" }) }))).not.toContain("没设费率");
  });

  it("列对应：显示猜的结果和丢了几列；必选没选会说；不声称适配了哪家平台", () => {
    const sheet = { headers: ["订单编号", "金额"], cells: [["1", "2"]], firstRow: 2, dropped: 3 };
    const props = { sheet, onChange: nothing, channel: channel({ feeRate: null }), remember: true, onRemember: nothing };
    const ok = html(createElement(ImportColumnsStep, { ...props, mapping: { externalOrderNo: "订单编号", price: "金额" } }));
    expect(ok).toContain("买家资料 3 列已经丢掉");
    expect(ok).toContain('<option value="金额" selected="">');
    expect(ok).toContain("每一笔都要手动选是哪件");
    expect(ok).toContain("没设费率");
    expect(ok).not.toMatch(/还要选|适配/);
    expect(html(createElement(ImportColumnsStep, { ...props, mapping: {} }))).toContain("还要选：订单号、成交价");
  });

  it("预览：各类件数、要处理的排前面、手选和确认退货的入口", () => {
    const p = previewOf(line("1001"), line("1002", { action: "unmatched", need: 2, units: [], reason: "没有商家编码，请选是哪件" }), line("1003", { action: "confirm_return", reason: "发过货" }), line("", { action: "invalid", rows: [9], reason: "没有订单号", price: "", units: [] }));
    const out = html(createElement(ImportPreviewStep, { preview: p, picks: startPicks(p), onPick: nothing, returns: new Set(["1003"]), onReturn: nothing, loadUnits: loadListedUnits }));
    for (const s of ["全部 <b>4</b>", "新增 <b>1</b>", "要手选 <b>1</b>", "要确认退货 <b>1</b>", "无效 <b>1</b>", "跳过 <b>0</b>", "选件（还差 2 件）", "货已收到，记成退货", "第 9 行", "¥100.00"]) expect(out).toContain(s);
    expect(out.indexOf("1002")).toBeLessThan(out.indexOf("1001"));
    expect(out).toMatch(/type="checkbox" checked=""/);
  });

  it("几百笔时先显示 100 笔", () => {
    const p = previewOf(...Array.from({ length: 250 }, (_, i) => line(String(5000 + i))));
    const out = html(createElement(ImportPreviewStep, { preview: p, picks: {}, onPick: nothing, returns: new Set(), onReturn: nothing, loadUnits: loadListedUnits }));
    expect(out.match(/class="si-line"/g)).toHaveLength(100);
    expect(out).toContain("还有 150 笔");
  });

  it("选件：别的订单占住的不列；已选的能去掉", () => {
    const units = [{ id: "a", name: "Acme 杯子", sku: "JP2612-001", seq: 1, of: 2, place: "inhand", listPrice: "120.00", orderNo: "DEMO-PO-1" }, { id: "b", name: "Acme 被占的", sku: null }];
    const out = html(createElement(UnitPicker, { label: "1002", chosen: [{ id: "c", name: "Acme 已选", sku: null }], lack: 1, open: true, onOpen: nothing, onChange: nothing, used: new Set(["b", "c"]), loadUnits: loadListedUnits }), [], { units, total: 40 });
    expect(out).toContain("第 1 / 2 件 · 在手 · 挂牌 ¥120.00 · 采购单 DEMO-PO-1");
    expect(out).not.toContain("被占的");
    expect(out).toContain("不选「Acme 已选」");
    expect(out).toContain("共 40 件");
  });

  it("设置 · 销售渠道：没设费率提醒、停用的标出来，没有删除", () => {
    const out = html(createElement(SalesChannelsSettings), [channel({ feeRate: null }), channel({ id: "c2", name: "闲鱼", feeRate: "0", hasSkuField: false, disabled: true })]);
    expect(out).toContain("没设费率，手续费按 0 记，记得改");
    expect(out).toContain("手续费 0%");
    expect(out).toContain("已停用");
    expect(out).toContain("没有商家编码，导入时手动选件");
    expect(out).not.toContain("删除");
  });
});
