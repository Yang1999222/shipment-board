/**
 * 复制自随身汇率 suishen-huilv@ef7c898 src/core/rules/index.ts（纯 TS 核心层）。
 * 只改了 import 路径（加 .ts 扩展名）。要同步上游请运行 node scripts/sync-fx-core.mjs，
 * 不要在这里直接改逻辑——改上游再同步，两边才不会走偏。
 */
import { add, div, sub } from '../money/index.ts';

/** 地区税费与退税规则；政策调整时只改这里的配置，不动计算代码 */
export interface RegionRule {
  code: string;
  name: string;
  currency: string;
  /** 标准增值税 / 消费税率（小数，0.10 = 10%） */
  taxRate: string;
  /** 离境退税率（小数，0 = 不适用退税） */
  refundRate: string;
  refundMode: 'departure-refund' | 'none';
  /** 界面提示，说明适用条件与注意事项 */
  note: string;
}

export const REGION_RULES: Record<string, RegionRule> = {
  JP: {
    code: 'JP',
    name: '日本',
    currency: 'JPY',
    taxRate: '0.10',
    refundRate: '0.10',
    refundMode: 'departure-refund',
    note: '2026-11-01 起先付含税价，离境时办理退税；清单同时显示实付与退税后金额。规则以日本税关最新公告为准。'
  },
  KR: {
    code: 'KR',
    name: '韩国',
    currency: 'KRW',
    taxRate: '0.10',
    refundRate: '0.10',
    refundMode: 'departure-refund',
    note: '免税店当场免税或离境退税，门槛与手续按当地商场 / 税关规定。'
  },
  TH: {
    code: 'TH',
    name: '泰国',
    currency: 'THB',
    taxRate: '0.07',
    refundRate: '0.07',
    refundMode: 'departure-refund',
    note: '离境退税需符合购物金额与商店标识条件，机场办理。'
  },
  EU: {
    code: 'EU',
    name: '欧盟（法 / 德 / 意等）',
    currency: 'EUR',
    taxRate: '0.20',
    refundRate: '0.12',
    refundMode: 'departure-refund',
    note: '增值税率按国别不同，离境退税由商店开具退税单；退税率为估算值。'
  },
  CN: {
    code: 'CN',
    name: '中国大陆',
    currency: 'CNY',
    taxRate: '0.13',
    refundRate: '0',
    refundMode: 'none',
    note: '境内日常购物无离境退税。'
  }
};

export const DEFAULT_REGION_CODE = 'JP';

export function getRule(code: string): RegionRule | undefined {
  return REGION_RULES[code];
}

export interface RefundBreakdown {
  /** 退税后净额 */
  net: string;
  /** 可退税额 */
  refunded: string;
}

/** 含税实付价 → 退税后净额与可退税额；不适用退税时 refunded 为 0 */
export function computeRefund(gross: string, rule: RegionRule): RefundBreakdown {
  if (rule.refundMode === 'none' || rule.refundRate === '0') {
    return { net: gross, refunded: '0' };
  }
  const net = div(gross, add('1', rule.refundRate));
  return { net, refunded: sub(gross, net) };
}
