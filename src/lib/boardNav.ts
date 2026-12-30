import type { MemberRole } from "./membersApi.ts";

export type BoardViewId =
  | "home"
  | "stock"
  | "sales"
  | "aiAssistant"
  | "aiAnalysis"
  | "tasks"
  | "mail"
  | "review"
  | "trackWatch"
  | "calendar"
  | "ledger"
  | "bill"
  | "fx"
  | "estimator"
  | "transitMap"
  | "recent"
  | "tools"
  | "providers"
  | "forwarding"
  | "warehouses"
  | "settings";

export type BoardNavItem = {
  id: BoardViewId;
  label: string;
  hint: string;
};

export type BoardNavGroup = {
  id: string;
  label: string;
  /** Folder-style template block in the fixed sidebar. */
  kind: "pinned" | "workspace" | "more";
  items: BoardNavItem[];
  defaultOpen?: boolean;
};

/** Fixed primary workspace items (home flow + A–D taxonomy). */
export const WORKSPACE_NAV_ITEMS: BoardNavItem[] = [
  {
    id: "home",
    label: "主界面",
    hint: "今天要处理什么、压了多少钱、赚了多少",
  },
  {
    id: "stock",
    label: "库存总表",
    hint: "每件货一行：在哪、成本、上架、卖出",
  },
  {
    id: "sales",
    label: "卖出",
    hint: "记卖出、发货、退货，看利润",
  },
  {
    id: "aiAssistant",
    label: "AI 助手",
    hint: "长对话、会话历史（和 Ctrl+J 抽屉共用；只读，改动先确认）",
  },
  {
    id: "aiAnalysis",
    label: "AI 分析",
    hint: "问一句就统计：买了什么、花了多少、物流快慢（只读，用时才跑）",
  },
  {
    id: "tasks",
    label: "待办事情清单",
    hint: "需要你处理的行动项",
  },
  {
    id: "mail",
    label: "收到的邮件",
    hint: "每封信认没认出来、归到哪一单，能标记、能改",
  },
  {
    id: "review",
    label: "核实队列",
    hint: "关联已有或确认新建",
  },
  {
    id: "trackWatch",
    label: "物流动态检测",
    hint: "缺号 / 无轨迹 / 久未更新",
  },
  {
    id: "calendar",
    label: "日历",
    hint: "预计送达、待办、核实、费用按日期看",
  },
  {
    id: "ledger",
    label: "清单",
    hint: "订单台账与筛选",
  },
  {
    id: "bill",
    label: "账单",
    hint: "每月花了多少（折合人民币）",
  },
];

export const MORE_NAV_ITEMS: BoardNavItem[] = [
  {
    id: "fx",
    label: "汇率换算",
    hint: "多币种换算、折扣退税、记成订单",
  },
  {
    id: "estimator",
    label: "送达估算",
    hint: "按同线路已签收的包裹估送达日期、各段要几天",
  },
  {
    id: "transitMap",
    label: "运输地图",
    hint: "在途包裹在地图上的位置和路线",
  },
  {
    id: "recent",
    label: "最近更新",
    hint: "最新物流事件",
  },
  {
    id: "tools",
    label: "录入与运维",
    hint: "邮件、导入、拆箱、导出",
  },
  {
    id: "providers",
    label: "物流供应商",
    hint: "查件用哪家、填密钥、测试连接",
  },
  {
    id: "warehouses",
    label: "转运仓库",
    hint: "服务商仓和自定义仓：地址、存放规则、入仓备注",
  },
  {
    id: "forwarding",
    label: "我的转运",
    hint: "各家转运商的包裹和物流进度",
  },
  {
    id: "settings",
    label: "设置",
    hint: "数据接入、自动查件、备份、访问",
  },
];

/**
 * v2.41.0 侧栏分组（Stitch v1.7.1 `75.md` / `ui_2.md`；v3.1 加「进销存」并重排）。置顶的入口不在分组里重复出现；
 * 前两组默认展开，其余默认收起，当前页所在的分组总是展开。
 */
export type SidebarGroupId = "trade" | "work" | "logistics" | "money" | "admin";

export const SIDEBAR_GROUPS: { id: SidebarGroupId; label: string; defaultOpen: boolean; items: BoardViewId[] }[] = [
  // v3.1 进销存最前，采购与物流第二组
  { id: "trade", label: "进销存", defaultOpen: true, items: ["home", "stock", "sales"] },
  {
    id: "logistics",
    label: "采购与物流",
    defaultOpen: true,
    items: ["ledger", "trackWatch", "warehouses", "forwarding", "mail", "review", "recent", "transitMap", "estimator", "providers"],
  },
  { id: "work", label: "工作台", defaultOpen: false, items: ["tasks", "calendar", "aiAssistant", "aiAnalysis"] },
  { id: "money", label: "费用", defaultOpen: false, items: ["bill", "fx"] },
  { id: "admin", label: "管理", defaultOpen: false, items: ["tools", "settings"] },
];

/** 「收到的邮件」只有管理员能看：别的角色，侧栏里不列、通到那儿的按键也不给。看角色，不看是不是成员账号——成员也能设成管理员。 */
export const canOpenView = (id: BoardViewId, role?: MemberRole): boolean => id !== "mail" || !role || role === "admin";

/** 分组里实际显示的入口：去掉已经置顶的。 */
export function groupItemsWithoutPinned(items: BoardViewId[], pins: BoardViewId[]): BoardViewId[] {
  return items.filter((id) => !pins.includes(id));
}

/** 这个分组现在展开吗：当前页在里面就展开，否则按记住的，没记过按默认。 */
export function isGroupOpen(
  group: { id: string; defaultOpen: boolean; items: BoardViewId[] },
  stored: SectionOpenState,
  active: BoardViewId,
): boolean {
  if (group.items.includes(active)) return true;
  const v = stored[group.id];
  return typeof v === "boolean" ? v : group.defaultOpen;
}

export const ALL_NAV_ITEMS: BoardNavItem[] = [
  ...WORKSPACE_NAV_ITEMS,
  ...MORE_NAV_ITEMS,
];

const ITEM_BY_ID = new Map(ALL_NAV_ITEMS.map((i) => [i.id, i]));

export function getNavItem(id: BoardViewId): BoardNavItem {
  return ITEM_BY_ID.get(id)!;
}

/**
 * Fixed sidebar template slots — order and labels are stable product chrome.
 * `pinned` items are filled at runtime from local preferences.
 */
export const SIDEBAR_TEMPLATE = {
  brand: {
    product: "物流进度",
    tagline: "个人跨境购物 / 转运台账",
  },
  quickActions: [
    { id: "home" as const, label: "打开主界面" },
    { id: "ledger" as const, label: "打开清单" },
  ],
  sections: [
    {
      id: "pinned",
      label: "置顶",
      kind: "pinned" as const,
      defaultOpen: true,
    },
    {
      id: "work",
      label: "工作区",
      kind: "workspace" as const,
      defaultOpen: true,
      items: WORKSPACE_NAV_ITEMS,
    },
    {
      id: "more",
      label: "更多",
      kind: "more" as const,
      defaultOpen: true,
      items: MORE_NAV_ITEMS,
    },
  ],
} as const;

/** @deprecated prefer SIDEBAR_TEMPLATE — kept for older imports/tests. */
export const BOARD_NAV_GROUPS: BoardNavGroup[] = [
  {
    id: "work",
    label: "工作区",
    kind: "workspace",
    items: WORKSPACE_NAV_ITEMS,
    defaultOpen: true,
  },
  {
    id: "more",
    label: "更多",
    kind: "more",
    items: MORE_NAV_ITEMS,
    defaultOpen: true,
  },
];

export const BOARD_VIEW_LABEL: Record<BoardViewId, string> = {
  home: "主界面",
  stock: "库存总表",
  sales: "卖出",
  aiAssistant: "AI 助手",
  aiAnalysis: "AI 分析",
  tasks: "待办事情清单",
  mail: "收到的邮件",
  review: "核实队列",
  trackWatch: "物流动态检测",
  calendar: "日历",
  ledger: "清单",
  bill: "账单",
  fx: "汇率换算",
  estimator: "送达估算",
  transitMap: "运输地图",
  recent: "最近更新",
  tools: "录入与运维",
  providers: "物流供应商",
  warehouses: "转运仓库",
  forwarding: "我的转运",
  settings: "设置",
};

const VIEW_KEY = "wuliu-board-view-v1";
const PIN_KEY = "wuliu-sidebar-pins-v1";
const SECTION_OPEN_KEY = "wuliu-sidebar-sections-v1";

/** Default pinned set for a fresh profile (Stitch sidebar seed). */
export const DEFAULT_PINNED: BoardViewId[] = ["home", "trackWatch", "aiAssistant"];

const VALID = new Set<string>(ALL_NAV_ITEMS.map((i) => i.id));

export function isBoardViewId(
  value: string | null | undefined,
): value is BoardViewId {
  return Boolean(value && VALID.has(value));
}

export function readBoardView(): BoardViewId {
  if (typeof window === "undefined") return "home";
  try {
    const raw = window.localStorage.getItem(VIEW_KEY);
    if (isBoardViewId(raw)) return raw;
  } catch {
    /* ignore */
  }
  return "home";
}

export function writeBoardView(view: BoardViewId): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(VIEW_KEY, view);
  } catch {
    /* ignore */
  }
}

export function normalizePinned(ids: unknown): BoardViewId[] {
  if (!Array.isArray(ids)) return [...DEFAULT_PINNED];
  const seen = new Set<BoardViewId>();
  const out: BoardViewId[] = [];
  for (const raw of ids) {
    if (!isBoardViewId(String(raw))) continue;
    const id = String(raw) as BoardViewId;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * v2.66.0 新入口「AI 助手」（Stitch：置顶里「物流动态检测」下面）。以前存过置顶的，
 * 补进去一次（放在物流动态检测后面，没有就放最后）；之后取消置顶就不再补。
 */
export const AI_ASSISTANT_PIN_FLAG = "wuliu.pins.aiAssistant";

export function withAiAssistantPin(pins: BoardViewId[]): BoardViewId[] {
  if (pins.includes("aiAssistant")) return pins;
  const at = pins.indexOf("trackWatch");
  return at < 0 ? [...pins, "aiAssistant"] : [...pins.slice(0, at + 1), "aiAssistant", ...pins.slice(at + 1)];
}

export function readPinnedViews(): BoardViewId[] {
  if (typeof window === "undefined") return [...DEFAULT_PINNED];
  try {
    const raw = window.localStorage.getItem(PIN_KEY);
    if (!raw) return [...DEFAULT_PINNED];
    const pins = normalizePinned(JSON.parse(raw));
    if (window.localStorage.getItem(AI_ASSISTANT_PIN_FLAG)) return pins;
    window.localStorage.setItem(AI_ASSISTANT_PIN_FLAG, "1");
    const next = withAiAssistantPin(pins);
    window.localStorage.setItem(PIN_KEY, JSON.stringify(next));
    return next;
  } catch {
    return [...DEFAULT_PINNED];
  }
}

export function writePinnedViews(ids: BoardViewId[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PIN_KEY, JSON.stringify(normalizePinned(ids)));
  } catch {
    /* ignore */
  }
}

export function togglePinnedView(
  pins: BoardViewId[],
  id: BoardViewId,
): BoardViewId[] {
  if (pins.includes(id)) return pins.filter((p) => p !== id);
  return normalizePinned([...pins, id]);
}

export type SectionOpenState = Record<string, boolean>;

/** 记住的分组展开状态（只有点过的分组有值；旧版的 work / more 键忽略 more）。 */
export function readSectionOpenState(): SectionOpenState {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(SECTION_OPEN_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: SectionOpenState = {};
    for (const key of ["pinned", ...SIDEBAR_GROUPS.map((g) => g.id)]) {
      if (typeof parsed[key] === "boolean") out[key] = parsed[key] as boolean;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeSectionOpenState(state: SectionOpenState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SECTION_OPEN_KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}
