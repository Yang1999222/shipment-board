/**
 * 清单 view state: status filter, platform chip, search and page.
 *
 * Lives above the ledger page so opening a detail page and coming back keeps
 * the same filters and page. The page resets in the setters (not in effects),
 * and a platform that no longer has rows simply reads as 全部平台.
 */
import { useDeferredValue, useMemo, useState } from "react";
import { usePinyinVersion } from "../lib/pinyinMatch.ts";
import { exactFirst, exactTrackingMatches, splitByOwnFields } from "../lib/boardSearch.ts";
import { countBoardUnits, formatBoardUnitHint } from "../lib/boardUnits.ts";
import { matchesLedgerFilter } from "../lib/ledgerFilters.ts";
import { slicePage } from "../lib/pagination.ts";
import {
  PLATFORM_ALL,
  filterByPlatform,
  listPlatforms,
} from "../lib/platformFilter.ts";
import { TAG_FILTER_ALL, TAG_FILTER_NONE, matchesTagFilter, tagOptions } from "../lib/shipmentTags.ts";
import type { BoardTag } from "../lib/tagsApi.ts";
import { CATEGORY_FILTER_NONE, CATEGORY_FILTER_TODO, categoryOptions, matchesShipmentCategory, type BoardCategory } from "../lib/categoriesApi.ts";
import type { FilterKey, Shipment } from "../types.ts";

export const LEDGER_PAGE_SIZE = 8;

export function useLedgerView(shipments: Shipment[], tags?: BoardTag[], categories?: BoardCategory[], leftOutIds?: string[]) {
  const [filter, setFilterRaw] = useState<FilterKey>("all");
  const [platformRaw, setPlatformRaw] = useState(PLATFORM_ALL);
  const [query, setQueryRaw] = useState("");
  // v2.37.0 标签筛选（"" 全部 / "__none" 未打标签 / 标签 id）
  const [tagRaw, setTagRaw] = useState(TAG_FILTER_ALL);
  // v2.47.0 货物分类筛选（"" 全部 / "__none" 未分类 / "__todo" 待分类 / 一级或二级 id）
  const [categoryRaw, setCategoryRaw] = useState("");
  const [page, setPage] = useState(1);

  const setFilter = (next: FilterKey) => {
    setFilterRaw(next);
    setPage(1);
  };
  const setPlatform = (next: string) => {
    setPlatformRaw(next);
    setPage(1);
  };
  const setTag = (next: string) => {
    setTagRaw(next);
    setPage(1);
  };
  const setCategory = (next: string) => {
    setCategoryRaw(next);
    setPage(1);
  };
  const setQuery = (next: string) => {
    setQueryRaw(next);
    setPage(1);
  };

  const statusFiltered = useMemo(
    () => shipments.filter((s) => matchesLedgerFilter(s, filter)),
    [filter, shipments],
  );
  const platforms = useMemo(() => listPlatforms(statusFiltered), [statusFiltered]);
  const platform = platforms.includes(platformRaw) ? platformRaw : PLATFORM_ALL;
  const byPlatform = useMemo(
    () => filterByPlatform(statusFiltered, platform),
    [statusFiltered, platform],
  );
  const tagChoices = useMemo(() => tagOptions(byPlatform, tags, tagRaw), [byPlatform, tags, tagRaw]);
  // 标签被删掉了（选项里没有）就当没选
  const tag =
    tagRaw === TAG_FILTER_ALL || tagChoices.options.some((t) => t.id === tagRaw) || (tagRaw === TAG_FILTER_NONE && tagChoices.none > 0)
      ? tagRaw
      : TAG_FILTER_ALL;
  const byTag = useMemo(
    () => (tag === TAG_FILTER_ALL ? byPlatform : byPlatform.filter((s) => matchesTagFilter(s, tag))),
    [byPlatform, tag],
  );
  // 人设成未分类的单，「待分类」里不算
  const leftOut = useMemo(() => new Set(leftOutIds), [leftOutIds]);
  const categoryChoices = useMemo(() => categoryOptions(byTag, categories, categoryRaw, leftOut), [byTag, categories, categoryRaw, leftOut]);
  // 分类被删掉了（选项里没有）就当没选；「未分类」一直可选（设置里「批量分类」会跳过来）
  const category =
    !categoryRaw || categoryRaw === CATEGORY_FILTER_NONE || categoryRaw === CATEGORY_FILTER_TODO || categoryChoices.options.some((c) => c.id === categoryRaw) ? categoryRaw : "";
  const filtered = useMemo(
    () => (category ? byTag.filter((s) => matchesShipmentCategory(s, category, categories, leftOut)) : byTag),
    [byTag, category, categories, leftOut],
  );

  // The input shows every keystroke at once; filtering 2000+ rows runs in a
  // deferred, interruptible render so fast typing never waits on the list.
  const deferredQuery = useDeferredValue(query);
  // v2.29.0 搜单号时：单号 / 订单号 / 商品名对上的是结果；只在备注、物流文字里提到的
  // 单独放（mentions），清单下面折叠显示。一票都没对上时才直接列出提到的。
  // v2.30.0 拼音字典加载好后重新算一次
  const pinyinVersion = usePinyinVersion(deferredQuery);
  const split = useMemo(
    () => splitByOwnFields(filtered, deferredQuery),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filtered, deferredQuery, pinyinVersion],
  );
  const mentionsOnly = split.own.length === 0 && split.mentions.length > 0;
  const visible = useMemo(
    () => exactFirst(mentionsOnly ? split.mentions : split.own, deferredQuery),
    [split, mentionsOnly, deferredQuery],
  );
  const mentions = mentionsOnly ? [] : split.mentions;
  // v2.26.0 单号完全一致的运单（不管上面的状态 / 平台筛选），给「打开运单」用
  const exact = useMemo(() => exactTrackingMatches(shipments, deferredQuery), [shipments, deferredQuery]);
  const unitHint = useMemo(() => formatBoardUnitHint(countBoardUnits(visible)), [visible]);
  // slicePage clamps: a page past the end shows the last page.
  const paged = useMemo(() => slicePage(visible, page, LEDGER_PAGE_SIZE), [visible, page]);

  return {
    filter,
    setFilter,
    platform,
    platforms,
    setPlatform,
    tag,
    setTag,
    tagChoices,
    category,
    setCategory,
    categoryChoices,
    categories,
    query,
    deferredQuery,
    setQuery,
    setPage,
    filtered,
    visible,
    mentions,
    mentionsOnly,
    /** v2.36.0 没有完全对上的，visible 里是「相近」的（打错字 / 单号差一两位） */
    typo: split.typo,
    exact,
    unitHint,
    paged,
  };
}

export type LedgerView = ReturnType<typeof useLedgerView>;
