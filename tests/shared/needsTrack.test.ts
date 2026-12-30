/** 轨迹里说证件的话：在等、办好了，和状态灯说法一样。句子是编的，或者快递通用的说法。 */
import { describe, expect, it } from "vitest";
import { customsState, packageLight, papersState } from "../../shared/domain/packageLight.ts";
import { doneByTrack, waitingPapers } from "../../shared/domain/needsTrack.ts";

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

const track = (...texts: string[]) => texts.map((text, i) => ({ at: i + 1, text }));

describe("还在等吗", () => {
  it("从第一次说等算起；后面有别的动态，照样在等", () => {
    expect(waitingPapers(track("已揽收", WAIT[0]!, "航班已起飞", WAIT[2]!, "到达目的地机场"))).toEqual({ since: 2, last: 4 });
  });
  it("上传、验证、放行、派送以后不算；又被退回来重新算", () => {
    for (const s of ["已成功上传收货人信息", "身份信息已验证", "Released", "海关已放行", "上海浦东营业点 正在派送"]) expect(waitingPapers(track(WAIT[0]!, s)), s).toBeNull();
    expect(waitingPapers(track(WAIT[0]!, DONE[0]!, WAIT[5]!))).toEqual({ since: 3, last: 3 });
    expect(waitingPapers(track("已揽收", "出口清关完成"))).toBeNull();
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
