/** 轨迹里说要收件人办的事（交证件、去申报、去缴税）：在等、办好了，和状态灯说法一样。句子是编的，或者快递通用的说法。 */
import { describe, expect, it } from "vitest";
import { customsState, inCustoms, owes, packageLight, papersState, trackNeeds } from "../../shared/domain/packageLight.ts";
import { doneByTrack, waitingFor } from "../../shared/domain/needsTrack.ts";

const WAIT = [
  "正在等待收货人提供补充资料（身份证信息等）",
  "正在等待收貨人提供補充資料（身份證資訊等）",
  "Additional information is required to process through customs",
  "等待收件人上传身份证",
  "收件人尚未提交清关资料",
  "身份证信息审核未通过，请重新上传",
  "Clearance delay - Additional documentation needed from consignee",
  "Awaiting consignee ID",
];
const DONE = ["已成功上传收货人信息", "身份信息已验证", "身份证信息已通过验证", "清关资料已提交，等待海关审核", "已收到身份证信息，待海关放行", "Customs documents have been received", "Your ID has been verified"];
const NEITHER = [
  "收货人信息有误，派送失败", "等待寄件人提供补充资料", "Additional information required from shipper", "No additional information required", "无需提供身份证", "可能需要您提供身份证",
  "请凭身份证取件", "快件待取，请携带有效证件", "Shipment information sent to FedEx", "Shipping information received", "快件已揽收，预报信息已提交", "海关查验中", "",
];

it("在等、办好了、没提，分得清", () => {
  for (const s of WAIT) expect(papersState(s), s).toBe("wait");
  for (const s of DONE) expect(papersState(s), s).toBe("done");
  for (const s of NEITHER) expect(papersState(s), s).toBeNull();
});

it("状态灯：在等证件的亮黄灯「清关中」，中文英文一样；交好了的不再算在等", () => {
  const light = (latest: string) => packageLight({ stage: "in_transit", trackingNo: "JD9000000911", latest, lastEventAt: "2026-12-20T00:00:00Z" }, Date.parse("2026-12-20T06:00:00Z"));
  for (const s of WAIT) {
    expect(customsState(s), s).toBe("in");
    expect(light(s), s).toMatchObject({ color: "yellow", label: "清关中" });
  }
  expect(light("已成功上传收货人信息").color).toBe("blue");
  expect(light("等待寄件人提供补充资料").label).toBe("国际运输");
});

const TAX = "等待收件人缴税";
const DECLARE = "邮件需申报，请前往办理后领取";
const track = (...texts: string[]) => texts.map((text, i) => ({ at: i + 1, text }));

describe("还在等吗", () => {
  it("从第一次说等算起；后面有别的动态，照样在等", () => {
    expect(waitingFor(track("已揽收", WAIT[0]!, "航班已起飞", WAIT[2]!, "到达目的地机场"))).toEqual([{ need: "docs", since: 2, last: 4 }]);
  });
  it("上传、验证、放行、派送以后不算；又被退回来重新算", () => {
    for (const s of ["已成功上传收货人信息", "身份信息已验证", "Released", "海关已放行", "上海浦东营业点 正在派送"]) expect(waitingFor(track(WAIT[0]!, s)), s).toEqual([]);
    expect(waitingFor(track(WAIT[0]!, DONE[0]!, WAIT[5]!))).toEqual([{ need: "docs", since: 3, last: 3 }]);
    expect(waitingFor(track("已揽收", "出口清关完成"))).toEqual([]);
  });
  it("去申报、去缴税：缴过了、放行、派送以后不算", () => {
    expect(waitingFor(track("航班已起飞", TAX, "请收件人尽快缴纳税款"))).toEqual([{ need: "tax", since: 2, last: 3 }]);
    for (const s of ["税款已缴清", "Tax paid", "Payment received", "海关已放行", "正在派送"]) expect(waitingFor(track(TAX, s)), s).toEqual([]);
    for (const s of ["已完成申报", "申报成功", "无需申报", "清关资料已提交，等待海关审核", "海关已放行"]) expect(waitingFor(track(DECLARE, s)), s).toEqual([]);
    // 只写着还没办好、没写谁办的，不算办好，也不从那条算起
    expect(waitingFor(track("税费未付", TAX, "等待缴税", "航班已起飞"))).toEqual([{ need: "tax", since: 2, last: 2 }]);
  });
  it("各算各的：交了证件，税还要缴；到了缴税这一步，申报已经过了", () => {
    expect(waitingFor(track(WAIT[0]!, TAX))).toEqual([{ need: "docs", since: 1, last: 1 }, { need: "tax", since: 2, last: 2 }]);
    expect(waitingFor(track(WAIT[0]!, TAX, DONE[0]!)).map((w) => w.need)).toEqual(["tax"]);
    expect(waitingFor(track(DECLARE, TAX)).map((w) => w.need)).toEqual(["tax"]);
    expect(waitingFor(track(TAX, "身份信息已验证")).map((w) => w.need)).toEqual(["tax"]);
  });
  it("退走了、销毁了，没什么可办的了；「逾期将退回」还没退，照样在等", () => {
    for (const s of ["快件已退回寄件人", "已安排退运", "正在退运中", "因收件人未缴税，包裹已退运", "Returned to sender", "Shipment destroyed"]) expect(waitingFor(track(TAX, s)), s).toEqual([]);
    for (const s of ["请收件人尽快缴税，逾期将退运", "逾期未缴将退回寄件人", "Package will be returned to sender if duties are not paid"]) expect(waitingFor(track(TAX, s)).map((w) => w.need), s).toEqual(["tax"]);
    // 退回来的是资料，不是包裹
    for (const s of ["资料已退回，请重新上传", "申报被退回"]) expect(waitingFor(track(WAIT[0]!, s)).map((w) => w.need), s).toEqual(["docs"]);
  });
});

describe("首页只列明说了要收件人办的", () => {
  const needs = (s: string) => trackNeeds(s).wait.join("+");
  it.each([
    ["declare", ["【上海市】邮件需申报，请前往办理后领取", "郵件需申報，請前往辦理後領取", "等待收件人申报", "收件人尚未申报", "请重新申报", "申报有误，请重新申报", "等待收件人报关", "请收件人前往海关办理通关手续"]],
    ["tax", [
      "请补缴税款后领取", "請補繳稅款後領取", "请补缴税款后安排派送", "请完税后领取", "税单已生成，请尽快缴纳", "税单已生成，待收件人缴纳", "等待收件人缴税", "收件人税费未付", "需缴税，请前往办理", "海关已放行，请收件人缴纳税款",
      "Please pay duties and taxes", "Duties and taxes due. Please pay online", "Waiting for recipient to pay duties and taxes", "Awaiting payment of duties and taxes from the consignee", "Duties must be paid by the receiver",
    ]],
    ["docs", ["等待收件人提交申报材料", "请提交申报资料", "Waiting for the recipient to submit declaration materials", ...WAIT]],
    ["declare+tax", ["请尽快申报并缴纳税款"]],
  ])("%s", (want, list) => {
    for (const s of list) {
      expect(needs(s), s).toBe(want);
      // 列出来的，灯一定亮着「清关中」
      expect(inCustoms(s), s).toBe(true);
    }
  });
  it("没说谁去办的：只亮灯，不列", () => {
    for (const s of ["邮件需申报", "申报有误，请联系处理", "申报资料不全", "收件人申报有误", "等待缴税", "需补税", "税费未付", "关税未付，请联系客服", "税单已出，待缴纳", "您的包裹需缴税", "Awaiting tax payment", "Duties and taxes due", "Tax ID required", "Your package cannot be delivered until duties are paid"]) {
      expect(needs(s), s).toBe("");
      expect(inCustoms(s) && owes(s), s).toBe(true);
    }
  });
  it("别人替办的、寄件人的事、说的是别的：不列", () => {
    for (const s of ["正在为您报关", "您包裹正在报关中", "客户包裹正在办理清关手续", "已交由客户指定报关行报关", "需代收件人缴税", "因收件人未缴税，退回寄件人", "请寄件人办理报关手续", "出口需申报，请前往办理", "报关中，请您耐心等待", "客户已授权报关", "请如实申报", "如需申报，请联系客服", "派送时请支付税费", "Duties payable on delivery", "请支付运费", "未申报货件通知"]) expect(needs(s), s).toBe("");
  });
});

describe("来信之后办好了吗", () => {
  const done = (needs: ("docs" | "proof" | "tax")[], texts: string[], opts: { after?: number; delivered?: boolean; otherLeg?: boolean } = {}) =>
    doneByTrack(needs, { track: track(...texts), delivered: opts.delivered ?? false }, opts.after ?? 1, opts.otherLeg)?.text ?? null;

  it("证件：上传、验证、放行、派送、签收都算；来信以前的不算", () => {
    for (const s of [DONE[0]!, DONE[1]!, "海关已放行", "上海浦东营业点 正在派送"]) expect(done(["docs"], ["已揽收", s]), s).toBe(s);
    expect(done(["docs"], ["已揽收", "快件已签收"], { delivered: true })).toBe("快件已签收");
    expect(done(["docs"], [DONE[0]!, "航班已起飞"], { after: 1 })).toBeNull();
    expect(done(["docs"], ["已揽收", "航班已起飞", "清关中"])).toBeNull();
    // 写着「后派送」「后放行」，可是还要先去缴税
    expect(done(["docs"], ["已揽收", "请补缴税款后安排派送", "请补缴税款后放行"])).toBeNull();
  });
  it("付款凭证：交了身份证不算，放行了才算", () => {
    expect(done(["docs", "proof"], ["已揽收", DONE[0]!])).toBeNull();
    expect(done(["docs", "proof"], ["已揽收", DONE[0]!, "海关已放行"])).toBe("海关已放行");
  });
  it("税费：放行、签收了也不算，常常签收后才来催", () => {
    expect(done(["docs", "tax"], ["已揽收", DONE[0]!, "海关已放行", "快件已签收"], { delivered: true })).toBeNull();
  });
  it("说的可能是另一程：派送、签收不算，证件和放行算", () => {
    expect(done(["docs"], ["已揽收", "正在派送", "快件已签收"], { delivered: true, otherLeg: true })).toBeNull();
    expect(done(["docs"], ["已揽收", "海关已放行"], { otherLeg: true })).toBe("海关已放行");
    expect(done(["docs"], ["已揽收", DONE[1]!], { otherLeg: true })).toBe(DONE[1]);
  });
});
