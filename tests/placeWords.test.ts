/** v2.23.0 认不出的地名：从物流里挑像地名的词；自定义地名装进地名表。 */
import { afterEach, describe, expect, it } from "vitest";
import { candidateWords } from "../src/domain/placeWords.ts";
import { countryIn, customKey, eventPlace, isIgnoredWord, placeByKey, placeIn, setCustomPlaces, type CustomPlace } from "../src/domain/places.ts";
import { customPlaceText } from "../src/lib/transitMapApi.ts";

describe("挑像地名的词", () => {
  it("takes bracketed facility names, Chinese place words and English place names", () => {
    expect(candidateWords("Shipment loaded at 【Demo 白云镇中北路店】")).toEqual(["Demo 白云镇中北路店"]);
    expect(candidateWords("快件已到达【东莞虎门转运中心】")).toEqual(["东莞虎门转运中心"]);
    expect(candidateWords("快件到达 嘉兴海宁分拨中心")).toEqual(["嘉兴海宁分拨中心"]);
    expect(candidateWords("快件在【金华义乌营业部】已装车")).toEqual(["金华义乌营业部"]);
    expect(candidateWords("Arrived at Hebron Hub")).toEqual(["Hebron"]);
    expect(candidateWords("Departed from facility HEBRON, KY")).toEqual(["HEBRON, KY"]);
    expect(candidateWords("Arrived at Sort Facility CINCINNATI")).toEqual(["CINCINNATI"]);
  });

  it("leaves out verbs, generic words and tracking numbers", () => {
    expect(candidateWords("包裹处理中")).toEqual([]);
    expect(candidateWords("已签收，签收人：本人")).toEqual([]);
    expect(candidateWords("Out for delivery")).toEqual([]);
    expect(candidateWords("到达 海关")).toEqual([]);
    expect(candidateWords("Label created SF0000000000001")).toEqual([]);
    expect(candidateWords("At ABC12345DEF")).toEqual([]);
    expect(candidateWords("")).toEqual([]);
  });
});

describe("这段文字说的是哪个国家", () => {
  it.each([
    ["日本", "JP"], ["中国香港", "HK"], ["中国台湾", "TW"], ["中国大陆", "CN"], ["英国", "GB"], ["德国仓", "DE"], ["us", "US"], ["大阪仓", "JP"], ["Portland, OR", "US"], ["其他", null], ["莱比锡", null], [null, null],
  ])("%s → %s", (text, code) => expect(countryIn(text)).toBe(code));
});

describe("自定义地名", () => {
  afterEach(() => setCustomPlaces([]));
  const c = (p: Partial<CustomPlace> & { id: string; alias: string }): CustomPlace => ({
    placeKey: null,
    label: null,
    lat: null,
    lon: null,
    country: null,
    ignored: false,
    ...p,
  });

  it("maps a word to a built-in place, ahead of the built-in match", () => {
    expect(placeIn("快件在【Demo 白云镇中北路店】")).toBeNull();
    setCustomPlaces([c({ id: "1", alias: "白云镇", placeKey: "guangzhou" })]);
    expect(placeIn("快件在【Demo 白云镇中北路店】")?.key).toBe("guangzhou");
    expect(eventPlace("已从 白云镇 发往 上海")?.key).toBe("guangzhou");
  });

  it("adds a new place with its own coordinates", () => {
    setCustomPlaces([c({ id: "2", alias: "Hebron", label: "赫布伦", lat: 39.06, lon: -84.7, country: "us" })]);
    const p = placeIn("Arrived at Hebron Hub");
    expect(p).toMatchObject({ key: customKey("2"), label: "赫布伦", country: "US", lat: 39.06, lon: -84.7 });
    expect(placeByKey(customKey("2"))?.label).toBe("赫布伦");
    setCustomPlaces([]);
    expect(placeByKey(customKey("2"))).toBeNull();
  });

  it("remembers words that are not places, and skips incomplete ones", () => {
    setCustomPlaces([c({ id: "3", alias: "Demo Gateway", ignored: true }), c({ id: "4", alias: "无坐标", lat: null, lon: null })]);
    expect(isIgnoredWord(" demo gateway ")).toBe(true);
    expect(placeIn("到达 无坐标")).toBeNull();
  });

  it("describes saved words", () => {
    expect(customPlaceText(c({ id: "1", alias: "白云镇", placeKey: "guangzhou" }))).toBe("→ 广州");
    expect(customPlaceText(c({ id: "2", alias: "Hebron", label: "赫布伦", lat: 39.06, lon: -84.7 }))).toBe("新地点「赫布伦」（39.06, -84.7）");
    expect(customPlaceText(c({ id: "3", alias: "x", ignored: true }))).toBe("不是地名");
  });
});
