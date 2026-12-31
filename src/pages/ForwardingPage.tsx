import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { AddPackageDrawer } from "../components/AddPackageDrawer.tsx";
import { BoxList } from "../components/BoxList.tsx";
import { ConsolidationPreviewPanel } from "../components/ConsolidationPreviewPanel.tsx";
import { CopyButton } from "../components/CopyButton.tsx";
import { DeleteShipmentsDialog, TrashIcon } from "../components/DeleteShipmentsDialog.tsx";
import { MoreMenu } from "../components/MoreMenu.tsx";
import type { OrderActions } from "../app/useOrderActions.ts";
import type { ApiOrder } from "../lib/ordersApi.ts";
import { fetchMainThumbs, imageUrl, MAIN_THUMBS_KEY, thumbOf } from "../lib/imagesApi.ts";
import { pollActiveTracks } from "../lib/dailySync.ts";
import {
  FORWARDER_TABS,
  FORWARDING_KEY,
  STAGE_TABS,
  stageChipFor,
  fetchForwarding,
  forwardingFor,
  matchesStage,
  saveForwarding,
  stageOf,
  takeForwardingPreset,
  type ForwardStage,
  type ForwarderId,
  type ForwardingData,
  type PackageForwarding,
} from "../lib/forwardingApi.ts";
import { isStaleShipment, shipmentLight } from "../lib/shipmentLight.ts";
import { ReceivedButton, type Receive } from "../components/ReceivedButton.tsx";
import { StatusLight } from "../components/StatusLight.tsx";
import {
  WAREHOUSES_KEY,
  fetchWarehouses,
  presetWarehouseNew,
  presetWarehouseSelected,
  warehouseFor,
  type Warehouse,
} from "../lib/warehousesApi.ts";
import { consolidateGate } from "../domain/consolidationPreview.ts";
import { shippingConflicts } from "../domain/shippingTags.ts";
import { copyText } from "../lib/aboutApi.ts";
import { pageWindow } from "../lib/pageWindow.ts";
import { PARCELS_KEY } from "../lib/parcelsApi.ts";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import { shanghaiMinute } from "../lib/shanghaiTime.ts";
import { allWordsMatch, normNumber, normText, typoMatches, typoNumberMatches } from "../lib/fuzzyMatch.ts";
import { pinyinMatches, usePinyinVersion } from "../lib/pinyinMatch.ts";
import { TAG_FILTER_ALL, TAG_FILTER_NONE, matchesTagFilter, tagOptions, tagText } from "../lib/shipmentTags.ts";
import { ORDER_TAG_MAX, TAGS_KEY, applyTag, useTags } from "../lib/tagsApi.ts";
import { TagChips, TagDot } from "../components/TagChips.tsx";
import type { Shipment } from "../types.ts";
import { useNow } from "../lib/useNow.ts";

const PAGE_SIZE = 20;
type Row = { s: Shipment; f: PackageForwarding; stale: boolean };

type Filters = {
  tab: ForwarderId | "all";
  stage: ForwardStage;
  onlyStale: boolean;
  search: string;
  platform: string;
  /** v2.37.0 标签（"" 全部 / "__none" 未打标签 / 标签 id） */
  tag: string;
  /** v2.43.0 所在仓库（"" 全部 / "__none" 没对上登记的仓库 / 仓库 id） */
  warehouse: string;
  page: number;
  /** v2.43.0 从转运仓库「查看在仓包裹」过来的（页头「← 返回转运仓库」） */
  back: { id: string; name: string } | null;
};

const WH_ALL = "";
const WH_NONE = "__none";
const DEFAULT_FILTERS: Filters = {
  tab: "all",
  stage: "active",
  onlyStale: false,
  search: "",
  platform: "",
  tag: "",
  warehouse: WH_ALL,
  page: 1,
  back: null,
};

/** 看详情再回来时还原筛选和页码（页面卸载后还在，刷新浏览器就回到默认）。 */
let lastFilters: Filters = DEFAULT_FILTERS;


/** 各家转运商官网（页签上的「前往 … 网站查看」）。 */
const FORWARDER_SITES: Partial<Record<ForwarderId, string>> = {
  myus: "https://www.myus.com/",
  buyandship: "https://www.buyandship.today/",
  jchere: "https://www.jchere.com/",
};
/**
 * 我的转运（v2.9.0，Stitch「我的转运」）：按转运商分页签看包裹，按运输阶段筛，
 * 停更的排前面并标出来。转运商由服务端自动识别，认错了可以在行里改。
 */
export function ForwardingPage({
  shipments,
  orders,
  apiOnline,
  onOpenShipment,
  onOpenTools,
  onPolled,
  actions,
  onOpenWarehouses,
}: {
  shipments: Shipment[];
  /** v2.31.0 删除 / 标成已签收（App 的 useOrderActions，提示条在页面底部）。 */
  actions?: Pick<OrderActions, "deleteShipments" | "markDelivered" | "completeShipment" | "busyKeys" | "notify">;
  /** 添加包裹时「关联已有订单」用 */
  orders: ApiOrder[];
  apiOnline: boolean;
  onOpenShipment: (pageId: string) => void;
  /** 「批量导入 / 邮件解析」→ 录入与运维 */
  onOpenTools: () => void;
  onPolled?: () => Promise<unknown> | void;
  /** v2.43.0「← 返回转运仓库」 */
  onOpenWarehouses?: () => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: FORWARDING_KEY, queryFn: fetchForwarding, enabled: apiOnline, staleTime: 30_000 });
  // 订单数据一变（查件、录入），转运信息也重读一次。
  useEffect(() => {
    if (apiOnline) void qc.invalidateQueries({ queryKey: FORWARDING_KEY });
  }, [shipments, apiOnline, qc]);

  // v2.18.0 转运仓库：显示仓库名、选仓库的下拉、按仓库搜索。
  const whs = useQuery({ queryKey: WAREHOUSES_KEY, queryFn: fetchWarehouses, enabled: apiOnline, staleTime: 60_000 });
  // 从转运仓库过来：按带来的转运商 / 仓库 / 阶段（或搜索词）筛，别的筛选回到默认。
  const [preset] = useState(() => {
    const p = takeForwardingPreset();
    if (p)
      lastFilters = {
        ...DEFAULT_FILTERS,
        tab: p.tab ?? "all",
        stage: p.stage ?? "active",
        search: p.search ?? "",
        warehouse: p.warehouseId ?? WH_ALL,
        back: p.fromWarehouse ?? null,
      };
    return p;
  });
  void preset;
  const [tab, setTab] = useState<ForwarderId | "all">(lastFilters.tab);
  const [stage, setStage] = useState<ForwardStage>(lastFilters.stage);
  const [onlyStale, setOnlyStale] = useState(lastFilters.onlyStale);
  const [search, setSearch] = useState(lastFilters.search);
  const [platform, setPlatform] = useState(lastFilters.platform);
  const [tagRaw, setTag] = useState(lastFilters.tag);
  const [warehouse, setWarehouse] = useState(lastFilters.warehouse);
  const [page, setPage] = useState(lastFilters.page);
  const [back, setBack] = useState(lastFilters.back);
  useEffect(() => {
    lastFilters = { tab, stage, onlyStale, search, platform, tag: tagRaw, warehouse, page, back };
  }, [tab, stage, onlyStale, search, platform, tagRaw, warehouse, page, back]);
  // v2.37.0 标签：筛选、批量打标签
  const tagList = useTags(apiOnline);
  const [tagMenu, setTagMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  // v2.16.0 添加包裹抽屉
  const [adding, setAdding] = useState(false);
  // v2.31.0 勾选（按卡片 id）和待确认删除的运单
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmDel, setConfirmDel] = useState<Shipment[] | null>(null);
  const [working, setWorking] = useState(false);
  // v2.35.0 合箱预览（勾选的包裹）
  const [previewing, setPreviewing] = useState(false);

  // 「停更 N 小时」「N 分钟前」每分钟走一次。
  const nowMs = useNow();

  // 只看服务端包裹（本地 / Notion 快照没有包裹 id，也没有转运信息）。
  const base = useMemo<Row[]>(
    () =>
      shipments
        .filter((s) => s.serverPackageId)
        .map((s) => ({ s, f: forwardingFor(s, q.data), stale: isStaleShipment(s, nowMs) })),
    [shipments, q.data, nowMs],
  );

  /** 包裹记的仓库文字对上的仓库：编码和名称都能搜到。 */
  const whText = (text: string | null): string[] => {
    const w = warehouseFor(text, whs.data);
    return w ? [w.code, w.name] : [];
  };

  const platforms = useMemo(() => [...new Set(base.map((r) => r.s.platform).filter(Boolean))].sort(), [base]);
  const tagChoices = useMemo(() => tagOptions(base.map((r) => r.s), tagList.data, tagRaw), [base, tagList.data, tagRaw]);
  const tag =
    tagRaw === TAG_FILTER_ALL || tagChoices.options.some((t) => t.id === tagRaw) || (tagRaw === TAG_FILTER_NONE && tagChoices.none > 0)
      ? tagRaw
      : TAG_FILTER_ALL;

  const needle = normText(search).trim();
  // v2.30.0 拼音 / v2.36.0 容错：字典加载好后重新算
  const pinyinVersion = usePinyinVersion(search);
  // v2.36.0 容错搜索：直接包含 / 拼音 / 几个词分开都对上；一票都没有时再找打错字、单号差一两位的（标「相近」）
  // v2.43.0 所在仓库（包裹记的仓库文字和登记的仓库对上）
  const inWarehouse = (r: Row): boolean => {
    if (warehouse === WH_ALL) return true;
    const w = warehouseFor(r.f.warehouse, whs.data);
    return warehouse === WH_NONE ? !w : w?.id === warehouse;
  };
  const { afterStage, typoSearch } = useMemo(() => {
    const scoped = base.filter(
      (r) => matchesStage(r.s, stage) && (!platform || r.s.platform === platform) && matchesTagFilter(r.s, tag) && inWarehouse(r),
    );
    if (!needle) return { afterStage: scoped, typoSearch: false };
    const fields = (r: Row) => [r.s.item, r.s.name, r.s.trackingNo, r.s.orderId, r.f.domesticTrackingNo, r.f.warehouse, ...whText(r.f.warehouse), tagText(r.s)];
    const nNeedle = normNumber(needle);
    const hit = scoped.filter((r) => {
      const fs = fields(r);
      return (
        fs.some((v) => v && (normText(v).includes(needle) || (nNeedle.length >= 4 && /\d/.test(nNeedle) && normNumber(v).includes(nNeedle)))) ||
        pinyinMatches([r.s.item, r.s.name, ...whText(r.f.warehouse), tagText(r.s)], search) ||
        allWordsMatch(fs, search)
      );
    });
    if (hit.length) return { afterStage: hit, typoSearch: false };
    const near = scoped.filter(
      (r) =>
        typoNumberMatches([r.s.trackingNo, r.s.orderId, r.f.domesticTrackingNo], search) ||
        typoMatches([r.s.item, r.s.name, r.f.warehouse, ...whText(r.f.warehouse)], search),
    );
    return { afterStage: near, typoSearch: near.length > 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, stage, platform, tag, warehouse, needle, search, whs.data, pinyinVersion]);

  const tabCounts = useMemo(() => {
    const c: Record<string, number> = { all: afterStage.length };
    for (const r of afterStage) c[r.f.forwarder] = (c[r.f.forwarder] || 0) + 1;
    return c;
  }, [afterStage]);

  const inTab = useMemo(() => (tab === "all" ? afterStage : afterStage.filter((r) => r.f.forwarder === tab)), [afterStage, tab]);
  const staleCount = useMemo(() => inTab.filter((r) => r.stale).length, [inTab]);
  const rows = useMemo(() => {
    const list = onlyStale ? inTab.filter((r) => r.stale) : [...inTab];
    list.sort((a, b) => Number(b.stale) - Number(a.stale) || (Date.parse(b.s.eventAt || "") || 0) - (Date.parse(a.s.eventAt || "") || 0));
    return list;
  }, [inTab, onlyStale]);

  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const cur = Math.min(page, totalPages);
  const shown = rows.slice((cur - 1) * PAGE_SIZE, cur * PAGE_SIZE);
  // v2.16.0 这一页各订单的商品主图（一次请求）。
  const shownOrderIds = useMemo(
    () => [...new Set(shown.map((r) => r.s.serverOrderId).filter((x): x is string => Boolean(x)))].sort(),
    [shown],
  );
  const thumbs = useQuery({
    queryKey: [...MAIN_THUMBS_KEY, shownOrderIds.join(",")],
    queryFn: () => fetchMainThumbs(shownOrderIds),
    enabled: apiOnline && shownOrderIds.length > 0,
    staleTime: 60_000,
  });
  // v2.43.0 换任何筛选都清空勾选（免得勾着看不见的包裹去合箱、删除）；翻页不清。
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
    setPicked(new Set());
  };
  const filtersDirty =
    tab !== "all" || stage !== "active" || onlyStale || search !== "" || platform !== "" || tagRaw !== "" || warehouse !== WH_ALL;
  const resetAll = () => {
    setTab("all");
    setStage("active");
    setOnlyStale(false);
    setSearch("");
    setPlatform("");
    setTag("");
    setWarehouse(WH_ALL);
    setPage(1);
    setPicked(new Set());
  };
  // 仓库下拉：登记的仓库（停用的只在有包裹时列出）+「没对上登记的仓库」
  const whChoices = useMemo(() => {
    const counts = new Map<string, number>();
    let none = 0;
    for (const r of base) {
      if (!matchesStage(r.s, stage)) continue;
      const w = warehouseFor(r.f.warehouse, whs.data);
      if (w) counts.set(w.id, (counts.get(w.id) || 0) + 1);
      else if ((r.f.warehouse || "").trim()) none += 1;
    }
    const list = (whs.data || []).filter((w) => w.active || counts.has(w.id) || w.id === warehouse);
    return { list: list.map((w) => ({ w, n: counts.get(w.id) || 0 })), none };
  }, [base, stage, whs.data, warehouse]);

  // 勾选只留还在列表里的（删掉 / 筛走的不算）。
  const pickedRows = useMemo(() => rows.filter((r) => picked.has(r.s.id)), [rows, picked]);
  const shownIds = shown.map((r) => r.s.id);
  const allShownPicked = shownIds.length > 0 && shownIds.every((id) => picked.has(id));
  const someShownPicked = shownIds.some((id) => picked.has(id));
  const togglePick = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const togglePage = (on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      for (const id of shownIds) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const clearPicked = () => setPicked(new Set());

  // v2.43.0 勾选条上的合箱校验（同转运商、同仓库、已入仓、至少 2 票）
  const gate = useMemo(
    () =>
      consolidateGate(
        pickedRows.map((r) => {
          const w = warehouseFor(r.f.warehouse, whs.data);
          const st = stageOf(r.s);
          return {
            forwarder: r.f.forwarder,
            forwarderName: FORWARDER_TABS.find((t) => t.id === r.f.forwarder)?.name || "其他 / 待识别",
            warehouse: w ? { id: w.id, code: w.code, name: w.name, freeDays: w.freeDays } : null,
            warehouseText: r.f.warehouse,
            atWarehouse: st === "at_warehouse",
            stageLabel: shipmentLight(r.s, Date.now()).label,
          };
        }),
      ),
    [pickedRows, whs.data],
  );
  // v2.44.0 转运标签冲突（液体 + 带电）：提示，不禁用
  const conflicts = useMemo(() => shippingConflicts(pickedRows.map((r) => (r.s.tags || []).map((t) => t.preset))), [pickedRows]);
  async function copyPickedNos() {
    const nos = [...new Set(pickedRows.map((r) => r.s.trackingNo.trim()).filter(Boolean))];
    if (!nos.length) {
      actions?.notify("选中的包裹都没有单号", "error");
      return;
    }
    const ok = await copyText(nos.join("\n"));
    if (ok) actions?.notify(`已复制 ${nos.length} 个单号（一行一个）`);
    else actions?.notify("复制失败：浏览器不让写剪贴板", "error");
  }

  async function runDelete(list: Shipment[], withBill: boolean) {
    if (!actions || working) return;
    setWorking(true);
    const ok = await actions.deleteShipments(list, { withBill, stageLabel: (x) => stageChipFor(x, Date.now()).text.split(" · ")[0]! });
    setWorking(false);
    if (ok) {
      setConfirmDel(null);
      clearPicked();
    }
  }

  async function runApplyTag(tagId: string, on: boolean) {
    if (working) return;
    const orderIds = [...new Set(pickedRows.map((r) => r.s.serverOrderId).filter((x): x is string => Boolean(x)))];
    if (!orderIds.length) return;
    setWorking(true);
    setTagMenu(false);
    const r = await applyTag(tagId, orderIds, on);
    const name = tagList.data?.find((t) => t.id === tagId)?.name || "标签";
    if (r.ok) {
      await qc.invalidateQueries({ queryKey: TAGS_KEY });
      await onPolled?.();
      const skipped = r.skipped ? `；${r.skipped} 单标签已满（最多 ${ORDER_TAG_MAX} 个）没加` : "";
      actions?.notify(on ? `已给 ${r.changed} 单打上「${name}」${skipped}` : `已从 ${r.changed} 单去掉「${name}」`);
    } else actions?.notify(r.message, "error");
    setWorking(false);
  }

  async function runMarkDelivered() {
    if (!actions || working) return;
    setWorking(true);
    const went = await actions.markDelivered(pickedRows.map((r) => r.s));
    setWorking(false);
    // 问了一句、点了「取消」：勾着的留着，去掉那一个再来
    if (went) clearPicked();
  }

  async function syncTracks() {
    if (!apiOnline || busy) return;
    setBusy(true);
    setMsg("正在查件…");
    try {
      const r = await pollActiveTracks({ mode: "manual" });
      setMsg(r.ok ? `查件完成：查了 ${r.polled ?? 0} 个 · 新物流 ${r.inserted ?? 0} 条` : r.message || "查件失败");
      await onPolled?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const stageWord = STAGE_TABS.find((t) => t.id === stage)!.label.replace("全部", "");

  if (previewing) {
    return (
      <section className="fwd-page" aria-label="我的转运 · 合箱">
        <header className="fwd-head">
          <div>
            <h1>我的转运 · 合箱</h1>
            <p>核对勾选的包裹，填上转运商给的下一段单号</p>
          </div>
        </header>
        <ConsolidationPreviewPanel
          rows={pickedRows}
          warehouses={whs.data}
          apiOnline={apiOnline}
          onBack={() => setPreviewing(false)}
          onRemove={(id) => togglePick(id, false)}
          onOpenWarehouse={
            onOpenWarehouses
              ? (id) => {
                  presetWarehouseSelected(id);
                  onOpenWarehouses();
                }
              : undefined
          }
          onBoxed={async () => {
            await onPolled?.();
            clearPicked();
            setPreviewing(false);
          }}
          notify={actions?.notify}
        />
      </section>
    );
  }

  return (
    <section className="fwd-page" aria-label="我的转运">
      {back && onOpenWarehouses ? (
        <p className="fwd-back">
          <button
            type="button"
            className="fwd-link"
            onClick={() => {
              presetWarehouseSelected(back.id);
              setBack(null);
              onOpenWarehouses();
            }}
          >
            ← 返回转运仓库
          </button>
          <span>（{back.name}）</span>
        </p>
      ) : null}
      <header className="fwd-head">
        <div>
          <h1>我的转运</h1>
          <p>
            查看各家转运商的包裹和物流进度
            {q.data && whs.data ? (
              <span className="fwd-sync-note" title="包裹的仓库和阶段一改，转运仓库页跟着变">
                已与转运仓库同步 · {syncStamp(Math.max(q.dataUpdatedAt, whs.dataUpdatedAt))}
              </span>
            ) : null}
          </p>
        </div>
        <div className="fwd-head-actions">
          <button type="button" className="btn-ghost" disabled={!apiOnline || busy} onClick={() => void syncTracks()}>
            ⟳ 同步物流
          </button>
          <button type="button" className="btn-primary" disabled={!apiOnline} onClick={() => setAdding(true)}>
            ＋ 添加包裹
          </button>
        </div>
      </header>
      {msg ? <p className="form-msg" role="status">{msg}</p> : null}
      {!apiOnline ? <p className="form-msg form-msg-error">服务端未连接：我的转运只显示服务端里的包裹。</p> : null}
      {q.error ? <p className="form-msg form-msg-error">{(q.error as Error).message}</p> : null}

      <BoxList apiOnline={apiOnline} shipments={shipments} warehouses={whs.data} onChanged={() => onPolled?.()} notify={actions?.notify} receiveBox={actions && ((list) => actions.markDelivered(list, (n) => `这一箱的 ${n} 个包裹已签收`))} />

      <div className="fwd-tabs" role="tablist" aria-label="转运商">
        {[{ id: "all" as const, name: "全部" }, ...FORWARDER_TABS].map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className="fwd-tab"
            onClick={() => reset(setTab)(t.id)}
          >
            {t.name}
            <span className="fwd-tab-n">{tabCounts[t.id] || 0}</span>
          </button>
        ))}
      </div>

      {tab !== "all" && FORWARDER_SITES[tab] ? (
        <p className="fwd-site">
          <a className="fwd-link" href={FORWARDER_SITES[tab]} target="_blank" rel="noopener noreferrer">
            前往 {FORWARDER_TABS.find((t) => t.id === tab)?.name} 网站查看 ↗
          </a>
        </p>
      ) : null}

      <div className="fwd-filters">
        <div className="fwd-filter-row">
          <div className="fwd-stages" role="group" aria-label="运输阶段">
            {STAGE_TABS.map((t) => (
              <button key={t.id} type="button" aria-pressed={stage === t.id} onClick={() => reset(setStage)(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          <label className="fwd-stale">
            <input type="checkbox" checked={onlyStale} onChange={(e) => reset(setOnlyStale)(e.target.checked)} />
            仅看需跟进（{staleCount}）
          </label>
        </div>
        <div className="fwd-filter-row">
          <input
            type="search"
            className="fwd-search"
            value={search}
            onChange={(e) => reset(setSearch)(e.target.value)}
            placeholder="搜索商品名、单号、订单号"
            aria-label="搜索商品名、单号、订单号"
          />
          <label className="fwd-platform">
            采购来源
            <select value={platform} onChange={(e) => reset(setPlatform)(e.target.value)}>
              <option value="">全部来源</option>
              {platforms.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          {tagChoices.options.length ? (
            <label className="fwd-platform">
              标签
              <select value={tag} onChange={(e) => reset(setTag)(e.target.value)}>
                <option value={TAG_FILTER_ALL}>全部标签</option>
                {tagChoices.options.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}（{t.count}）
                  </option>
                ))}
                {tagChoices.none ? <option value={TAG_FILTER_NONE}>未打标签（{tagChoices.none}）</option> : null}
              </select>
            </label>
          ) : null}
          {whChoices.list.length ? (
            <label className="fwd-platform">
              所在仓库
              <select value={warehouse} onChange={(e) => reset(setWarehouse)(e.target.value)}>
                <option value={WH_ALL}>全部仓库</option>
                {whChoices.list.map(({ w, n }) => (
                  <option key={w.id} value={w.id}>
                    {w.name}（{w.code}）· {n}
                  </option>
                ))}
                {whChoices.none ? <option value={WH_NONE}>没对上登记的仓库 · {whChoices.none}</option> : null}
              </select>
            </label>
          ) : null}
          <button type="button" className="btn-ghost btn-sm fwd-reset" disabled={!filtersDirty} onClick={resetAll}>
            重置
          </button>
        </div>
      </div>

      {typoSearch ? (
        <p className="search-typo-note" role="status">
          没有完全对得上「{search.trim()}」的包裹；下面是相近的 {afterStage.length} 票（可能打错了字，或单号差一两位）。
        </p>
      ) : null}

      <div className="fwd-table-wrap">
        <table className="fwd-table">
          <thead>
            <tr>
              <th className="fwd-pick">
                <label className="pick-hit">
                  <input
                    type="checkbox"
                    aria-label="全选本页运单"
                    checked={allShownPicked}
                    ref={(el) => {
                      if (el) el.indeterminate = !allShownPicked && someShownPicked;
                    }}
                    disabled={!shown.length || !actions}
                    onChange={(e) => togglePage(e.target.checked)}
                  />
                </label>
              </th>
              <th>商品</th>
              <th>转运商 / 仓库</th>
              <th>单号</th>
              <th>当前状态</th>
              <th>最新物流</th>
              <th>最后更新</th>
              <th className="fwd-act">操作</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <FwdRow
                key={r.s.id}
                row={r}
                nowMs={nowMs}
                data={q.data}
                warehouses={whs.data}
                thumbId={thumbOf(r.s, thumbs.data)}
                picked={picked.has(r.s.id)}
                onPick={actions ? (on) => togglePick(r.s.id, on) : undefined}
                onDelete={actions ? () => setConfirmDel([r.s]) : undefined}
                receive={actions && { onReceived: actions.completeShipment, busyKeys: actions.busyKeys }}
                onCopied={(text) => actions?.notify(`已复制单号 ${text}`)}
                editing={editing === r.s.serverPackageId}
                onEdit={(on) => setEditing(on ? r.s.serverPackageId! : null)}
                onSaved={() => {
                  setEditing(null);
                  // 改完这一票可能就不在现在这个标签里了，得说一声
                  actions?.notify("转运商和仓库已保存");
                  void qc.invalidateQueries({ queryKey: FORWARDING_KEY });
                  void qc.invalidateQueries({ queryKey: PARCELS_KEY });
                }}
                onOpen={() => onOpenShipment(r.s.pageId || r.s.id)}
                onOpenWarehouse={
                  onOpenWarehouses
                    ? (id) => {
                        presetWarehouseSelected(id);
                        onOpenWarehouses();
                      }
                    : undefined
                }
              />
            ))}
            {!shown.length ? (
              <tr>
                <td colSpan={8} className="fwd-empty">
                  {q.isLoading ? "读取中…" : "这里没有包裹。换个筛选，或点右上角「添加包裹」。"}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        <footer className="fwd-foot">
          <span>
            {rows.length
              ? `显示 ${(cur - 1) * PAGE_SIZE + 1}–${Math.min(rows.length, cur * PAGE_SIZE)} 条，共 ${rows.length} 条${stageWord}包裹 · 第 ${cur} / ${totalPages} 页`
              : `共 0 条${stageWord}包裹`}
          </span>
          {totalPages > 1 ? (
            <nav className="fwd-pager" aria-label="翻页">
              <button type="button" disabled={cur <= 1} onClick={() => setPage(cur - 1)}>
                上一页
              </button>
              {pageWindow(cur, totalPages).map((p, i) =>
                p === "…" ? (
                  <span key={`gap-${i}`}>…</span>
                ) : (
                  <button key={p} type="button" aria-current={p === cur ? "page" : undefined} onClick={() => setPage(p)}>
                    {p}
                  </button>
                ),
              )}
              <button type="button" disabled={cur >= totalPages} onClick={() => setPage(cur + 1)}>
                下一页
              </button>
            </nav>
          ) : null}
        </footer>
      </div>
      {pickedRows.length ? (
        <div className="fwd-selbar" data-floating="true" role="region" aria-label="已选运单">
          <span className="fwd-selbar-n">
            <span>
              已选 <b>{pickedRows.length}</b> 个运单
            </span>
            <small className="fwd-selbar-gate" data-ok={gate.ok || undefined} id="fwd-gate">
              {gate.reason}
            </small>
            {conflicts.map((c) => (
              <small key={c} className="fwd-selbar-conflict">
                ⚠ {c}
              </small>
            ))}
          </span>
          <span className="fwd-selbar-actions">
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={!apiOnline || !gate.ok}
              aria-describedby="fwd-gate"
              title="同一转运商、同一仓库、已入仓的包裹合成一箱"
              onClick={() => setPreviewing(true)}
            >
              ▣ 合箱
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => void copyPickedNos()}>
              复制单号
            </button>
            <button type="button" className="btn-ghost btn-sm" disabled={!actions || working} onClick={() => void runMarkDelivered()}>
              ✓ 已签收
            </button>
            <span className="fwd-tagmenu">
              <button
                type="button"
                className="btn-ghost btn-sm"
                aria-expanded={tagMenu}
                disabled={!apiOnline || working}
                title="给选中的运单所属订单打上 / 去掉一个标签"
                onClick={() => setTagMenu((v) => !v)}
              >
                🏷 打标签
              </button>
              {tagMenu ? (
                <span className="fwd-tagmenu-panel" role="group" aria-label="选择要打的标签">
                  {tagList.data?.length ? (
                    tagList.data.map((t) => {
                      const all = pickedRows.every((r) => r.s.tags?.some((x) => x.id === t.id));
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className="otp-option"
                          aria-pressed={all}
                          title={all ? `都已有「${t.name}」，点一下全部去掉` : `给选中的都打上「${t.name}」`}
                          onClick={() => void runApplyTag(t.id, !all)}
                        >
                          <TagDot color={t.color} />
                          {t.name}
                        </button>
                      );
                    })
                  ) : (
                    <span className="field-hint">还没有标签，先到「设置 · 标签与分类」新建。</span>
                  )}
                </span>
              ) : null}
            </span>
            <button
              type="button"
              className="btn-danger-ghost btn-sm"
              disabled={!actions || working}
              onClick={() => setConfirmDel(pickedRows.map((r) => r.s))}
            >
              <TrashIcon /> 删除
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={clearPicked}>
              取消选择
            </button>
          </span>
        </div>
      ) : null}
      {confirmDel ? (
        <DeleteShipmentsDialog
          shipments={confirmDel}
          busy={working}
          onCancel={() => setConfirmDel(null)}
          onConfirm={({ withBill }) => void runDelete(confirmDel, withBill)}
        />
      ) : null}
      {adding ? (
        <AddPackageDrawer
          orders={orders}
          defaultForwarder={tab === "all" ? null : tab}
          onNewWarehouse={
            onOpenWarehouses
              ? () => {
                  setAdding(false);
                  presetWarehouseNew();
                  onOpenWarehouses();
                }
              : undefined
          }
          onClose={() => setAdding(false)}
          onAdded={(m) => {
            setAdding(false);
            // 页面往下滚时顶上那行看不到，用底部提示条
            if (actions) actions.notify(m);
            else setMsg(m);
            void qc.invalidateQueries({ queryKey: FORWARDING_KEY });
            void qc.invalidateQueries({ queryKey: MAIN_THUMBS_KEY });
            void onPolled?.();
          }}
          onOpenExisting={(pageId) => {
            setAdding(false);
            onOpenShipment(pageId);
          }}
          onOpenTools={() => {
            setAdding(false);
            onOpenTools();
          }}
        />
      ) : null}
    </section>
  );
}

/** 「12-17 10:20」（北京时间） */
const syncStamp = (ms: number): string => shanghaiMinute(ms).slice(5);

function FwdRow({
  row,
  nowMs,
  data,
  warehouses,
  thumbId,
  editing,
  onEdit,
  onSaved,
  onOpen,
  onOpenWarehouse,
  picked,
  onPick,
  onDelete,
  receive,
  onCopied,
}: {
  row: Row;
  receive?: Receive;
  /** v2.65.0 点仓库名 → 转运仓库并选中这个仓 */
  onOpenWarehouse?: (warehouseId: string) => void;
  picked?: boolean;
  onPick?: (on: boolean) => void;
  onDelete?: () => void;
  onCopied?: (text: string) => void;
  nowMs: number;
  data: ForwardingData | undefined;
  warehouses: Warehouse[] | undefined;
  /** 商品主图（没有就显示名字的第一个字） */
  thumbId?: string;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onSaved: () => void;
  onOpen: () => void;
}) {
  const { s, f, stale } = row;
  const st = stageOf(s);
  const chip = stageChipFor(s, nowMs);
  // 停更几天已经写在状态标签上，这里只写包裹自己的轨迹
  const latest = s.packageLatest || s.latest || "暂无物流";
  const name = s.item || s.name || "（未命名商品）";
  const fName = FORWARDER_TABS.find((t) => t.id === f.forwarder)?.name || "其他";
  const unknown = f.forwarder === "other" && f.how !== "manual";
  const wh = warehouseFor(f.warehouse, warehouses);
  const needDomestic = !f.domesticTrackingNo && (st === "customs" || st === "domestic") && f.forwarder !== "other";
  return (
    <tr data-stale={stale || undefined} data-picked={picked || undefined}>
      <td className="fwd-pick">
        <label className="pick-hit">
          <input
            type="checkbox"
            aria-label={`选择 ${name}`}
            checked={Boolean(picked)}
            disabled={!onPick}
            onChange={(e) => onPick?.(e.target.checked)}
          />
        </label>
      </td>
      <td className="fwd-c-item">
        <div className="fwd-item">
          {thumbId ? (
            <img className="fwd-thumb" src={imageUrl(thumbId, "thumb")} alt="" loading="lazy" />
          ) : (
            <span className="fwd-thumb" aria-hidden="true">
              {[...name][0]}
            </span>
          )}
          <span className="fwd-cell2">
            <span className="fwd-name-line">
              <StatusLight light={chip.light} speak className="on-phone" />
              <strong title={name}>{name}</strong>
            </span>
            <small>{s.platform || "—"}</small>
            <TagChips tags={s.tags} max={2} category={s.category} />
          </span>
        </div>
      </td>
      <td data-label="转运商">
        {editing ? (
          <ForwarderEditor packageId={s.serverPackageId!} current={f} data={data} warehouses={warehouses} onCancel={() => onEdit(false)} onSaved={onSaved} />
        ) : (
          <span className="fwd-cell2">
            <button type="button" className="fwd-cell2 fwd-fwd" title="改转运商 / 仓库" onClick={() => onEdit(true)}>
              <strong>{unknown ? "待识别" : fName}</strong>
              {wh && onOpenWarehouse ? null : (
                <small>
                  {wh ? wh.name : f.warehouse || (unknown ? "点这里指定" : "—")}
                  {f.how === "manual" ? " · 手动" : ""}
                </small>
              )}
            </button>
            {wh && onOpenWarehouse ? (
              <small>
                <button type="button" className="fwd-link fwd-wh-link" title={`打开转运仓库 · ${wh.name}`} onClick={() => onOpenWarehouse(wh.id)}>
                  {wh.name}
                </button>
                {f.how === "manual" ? " · 手动" : ""}
              </small>
            ) : null}
          </span>
        )}
      </td>
      <td data-label="单号">
        <div className="fwd-cell2 fwd-nos">
          {s.trackingNo ? (
            <span className="fwd-no">
              <code>{s.trackingNo}</code>
              <CopyButton text={s.trackingNo} />
            </span>
          ) : (
            <span className="field-hint">没有单号</span>
          )}
          {f.domesticTrackingNo === s.trackingNo && s.trackingNo ? null : f.domesticTrackingNo ? (
            <span className="fwd-no">
              <code>{f.domesticTrackingNo}</code>
              <CopyButton text={f.domesticTrackingNo} />
            </span>
          ) : needDomestic ? (
            <small className="fwd-warn">国内段：待回传</small>
          ) : null}
        </div>
      </td>
      <td data-label="状态">
        <span className="pk-state">
          <StatusLight light={chip.light} className="on-wide" />
          <span className="fwd-chip" data-tone={chip.tone}>
            {chip.text}
          </span>
        </span>
      </td>
      <td data-label="最新物流">
        <span className="fwd-cell2">
          <span className="fwd-latest" title={latest}>
            {latest}
          </span>
          <small>{s.carrier || ""}</small>
        </span>
      </td>
      <td data-label="更新" className="fwd-when">{formatRelativeZh(s.eventAt, nowMs)}</td>
      <td className="fwd-act">
        <span className="fwd-act-row">
          <button type="button" className="fwd-link" onClick={onOpen}>
            查看物流
          </button>
          <ReceivedButton shipment={s} receive={receive} />
          <MoreMenu
            label={`更多操作：${name}`}
            items={[
              { label: "查看详情", icon: "eye", onSelect: onOpen },
              { label: "编辑", icon: "edit", onSelect: () => onEdit(true) },
              {
                label: "复制单号",
                icon: "copy",
                disabled: !s.trackingNo,
                onSelect: () => {
                  void navigator.clipboard?.writeText(s.trackingNo).then(
                    () => onCopied?.(s.trackingNo),
                    () => undefined,
                  );
                },
              },
              ...(onDelete ? [{ label: "删除运单", icon: "trash" as const, danger: true, separated: true, onSelect: onDelete }] : []),
            ]}
          />
        </span>
      </td>
    </tr>
  );
}

function ForwarderEditor({
  packageId,
  current,
  warehouses,
  onCancel,
  onSaved,
}: {
  packageId: string;
  current: PackageForwarding;
  data: ForwardingData | undefined;
  warehouses: Warehouse[] | undefined;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [fwd, setFwd] = useState<ForwarderId | "">(current.how === "manual" ? current.forwarder : "");
  const [wh, setWh] = useState(current.how === "manual" ? current.warehouse || "" : "");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const listId = `fwd-wh-${packageId}`;
  const active = (warehouses || []).filter((w) => w.active);
  async function save() {
    setBusy(true);
    setErr("");
    // v2.18.0：选了仓库但没选转运商时，用仓库关联的服务商，没有就沿用现在认出的。
    const picked = warehouseFor(wh, warehouses);
    const forwarder = fwd || (wh.trim() ? ((picked?.forwarder as ForwarderId | null) || current.forwarder) : null);
    const r = await saveForwarding(packageId, forwarder, wh);
    setBusy(false);
    if (r.ok) onSaved();
    else setErr(r.message || "保存失败");
  }
  return (
    <div className="fwd-editor">
      <select value={fwd} onChange={(e) => setFwd(e.target.value as ForwarderId | "")} aria-label="转运商">
        <option value="">自动识别</option>
        {FORWARDER_TABS.map((t) => (
          <option key={t.id} value={t.id}>
            {t.id === "other" ? "其他" : t.name}
          </option>
        ))}
      </select>
      <input
        value={wh}
        onChange={(e) => {
          setWh(e.target.value);
          const picked = warehouseFor(e.target.value, warehouses);
          if (picked?.forwarder && !fwd) setFwd(picked.forwarder as ForwarderId);
        }}
        placeholder={active.length ? "仓库：选或填（可不填）" : "仓库（可不填）"}
        aria-label="仓库"
        maxLength={80}
        list={active.length ? listId : undefined}
      />
      {active.length ? (
        <datalist id={listId}>
          {active.map((w) => (
            <option key={w.id} value={w.code}>
              {w.name}
            </option>
          ))}
        </datalist>
      ) : null}
      {err ? <small className="fwd-warn" role="alert">{err}</small> : null}
      <span>
        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void save()}>
          {busy ? "保存中…" : "保存"}
        </button>
      </span>
    </div>
  );
}
