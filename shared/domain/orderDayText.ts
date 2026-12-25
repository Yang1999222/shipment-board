/** 没有下单日期的单，用的是录入那天：写「录入」，不写成「下单」。 */
export const orderDayText = (day: string, recorded?: boolean) => `${day} ${recorded ? "录入" : "下单"}`;

/** 折人民币用的是哪天的汇率。 */
export const RATE_DAY_NOTE = "按下单那天的汇率，没有下单日期的按录入那天";
