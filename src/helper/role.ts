import { createContext, useContext } from "react";

/** 帮手外壳里是 true，老板的看板里没有 Provider，就是 false。 */
export const HelperContext = createContext(false);

/**
 * 现在是帮手在用吗。库存、卖出两页老板和帮手共用，靠它决定不画哪些东西：
 * 成本、利润、占用资金的列和数字卡，「没填成本」筛选、按成本排序，出库、撤销出库、补填成本、确认交易成功这些按钮。
 * 只是不画空格子和点了会被拒绝的按钮；数据本身服务端已经删掉了。
 */
export const useIsHelper = () => useContext(HelperContext);
