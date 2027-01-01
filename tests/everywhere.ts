import { afterEach, it } from "vitest";

const TZ = process.env.TZ;
/** 电脑在北京、在丹佛（比北京晚 15 小时）各跑一遍，结果都要对 */
export const everywhere = (name: string, run: () => void) => {
  for (const zone of ["Asia/Shanghai", "America/Denver"])
    it(`${name}（电脑在 ${zone}）`, () => {
      process.env.TZ = zone;
      run();
    });
};
afterEach(() => {
  if (TZ == null) delete process.env.TZ;
  else process.env.TZ = TZ;
});
/** 北京时间「2027-01-01 08:00」 */
export const bj = (s: string) => new Date(`${s}:00+08:00`);
