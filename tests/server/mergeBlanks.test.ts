/** 几个没单号的包裹对几个单号（mergeBlanks.ts）：包裹多得试不完时，同样的数据每次配出来都一样，认得出的照样配对。数据全是编的。 */
import { describe, expect, it } from "vitest";
import { type Box, fillBlanks, type Inside } from "../../server/services/orders/mergeBlanks.ts";

const AT = (h: number) => new Date(Date.UTC(2026, 11, 1) + h * 3_600_000);
const COUNT = 8;
const seq = Array.from({ length: COUNT }, (_, i) => i);
type Spec = { no?: string; fee?: string; carrier?: string };
/** 第 i 个录入的；编号的先后和录入的先后反着来 */
const box = (i: number, of: string, { no, fee, carrier }: Spec): Box => {
  const id = `${of}${String(COUNT - i).padStart(2, "0")}`;
  return { pkg: { id, trackingNo: no ?? null, carrier: carrier ?? null, createdAt: AT(i) } as Box["pkg"], of: [of], fees: fee ? [{ id: `f${id}`, kind: "forwarding_fee", scopeType: "package", scopeId: id, amount: fee, currency: "CNY", paidAt: AT(50) } as Box["fees"][number]] : [] };
};
/** 每次把两边打乱了再传 */
const shuffled = <T,>(list: readonly T[], by: number) => list.map((v, i) => [(i * 7 + by * 5 + ((i * by) % 3)) % 11, v] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
const pair = (blanks: Box[], numbered: Box[], inside: Inside = new Map()) => {
  const runs = seq.map((by) => {
    const { pairs, notes } = fillBlanks(shuffled(blanks, by), shuffled(numbered, by + 1), inside);
    return { pairs: pairs.map(([x, q]) => `${x.id}→${q.trackingNo}`), notes };
  });
  for (const r of runs) expect(r).toEqual(runs[0]);
  return runs[0]!;
};
const NO = (i: number) => `JD93900000${String(i + 1).padStart(2, "0")}`;
const right = seq.map((i) => `a${String(COUNT - i).padStart(2, "0")}→${NO(i)}`);

describe("八个没单号的对八个单号，试不完", () => {
  it("什么都看不出：先录入的对先录入的，每个单号上算了多少都说一声", () => {
    const got = pair(seq.map((i) => box(i, "a", { fee: String(10 + i) })), seq.map((i) => box(i, "b", { no: NO(i) })));
    expect(got.pairs).toEqual(right);
    expect(got.notes).toHaveLength(1);
    for (const i of seq) expect(got.notes[0]).toContain(`${NO(i)} 上算了转运费 ${10 + i} CNY`);
  });

  it("记过同一笔运费的：配成一对，不用说", () => {
    const got = pair(seq.map((i) => box(i, "a", { fee: String(10 + i) })), seq.map((i) => box(COUNT - i, "b", { no: NO(i), fee: String(10 + i) })));
    expect([[...got.pairs].sort(), got.notes]).toEqual([[...right].sort(), []]);
  });

  it("分过商品的：照里面装的配，不用说", () => {
    const blanks = seq.map((i) => box(i, "a", { fee: String(10 + i) }));
    const numbered = seq.map((i) => box(COUNT - i, "b", { no: NO(i) }));
    const inside: Inside = new Map([...blanks, ...numbered].map((b, i) => [b.pkg.id, [new Map([[`商品${i % COUNT}`, 1]])]]));
    const got = pair(blanks, numbered, inside);
    expect([[...got.pairs].sort(), got.notes]).toEqual([[...right].sort(), []]);
  });
});
