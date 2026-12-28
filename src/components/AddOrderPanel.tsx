import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { imagesKey, MAIN_THUMBS_KEY, prepareImage, ORDER_EDGE, uploadImage } from "../lib/imagesApi.ts";
import { loadImages, mainKeyOf, nextKey, saveImages, type DraftImage } from "../lib/orderImageDraft.ts";
import { OrderImagePicker } from "./OrderImagePicker.tsx";
import { ScreenshotOcr, type OcrFillValues } from "./ScreenshotOcr.tsx";
import { fileHash } from "../lib/clipboardImages.ts";
import { ORDER_MAX_IMAGES } from "../lib/imagesApi.ts";
import { clearDraft, draftHasContent, emptyDraft, loadDraft, saveDraft, todayDay, type AddOrderDraft } from "../lib/addOrderDraft.ts";
import { findDuplicateShipments } from "../lib/duplicateOrders.ts";
import {
  parsePasteHeuristic,
  type PasteCandidate,
} from "../lib/pasteParse.ts";
import { savePasteSource } from "../lib/sourceRecords.ts";
import { guessCarrier, normalizeTrackingNo } from "../lib/tracking.ts";
import { boardFetch } from "../lib/boardFetch.ts";
import { parseAmountText, parseLooseDay, parseOrderedAt } from "../domain/orderInput.ts";
import { MAX_PARCELS } from "../../shared/domain/parcels.ts";
import { EMPTY_PARCEL, itemsOf, itemTyped, parcelsTotal, parcelTyped, readParcels, sameNumberAt, totalNote, withItems, type ItemDraft, type ParcelDraft } from "../lib/newParcelForm.ts";
import { AmountCurrencyInput } from "./AmountCurrencyInput.tsx";
import { FreightInput } from "./FreightInput.tsx";
import { NewItemRows } from "./NewItemRows.tsx";
import { NewParcelBlock } from "./NewParcelBlock.tsx";
import type { Shipment } from "../types.ts";

type Mode = "paste" | "manual";

export type { ConfirmedOrderInput } from "../domain/orderInput.ts";
import type { ConfirmedOrderInput } from "../domain/orderInput.ts";

export type ConfirmResult = {
  ok: boolean;
  message: string;
  /** v2.32.0 写入后的订单、第一行商品、第一个包裹（上传图片用） */
  orderId?: string;
  orderItemId?: string | null;
  packageId?: string | null;
};

/** 手动填写这一栏的值（截图识别直接写入时不经过表单状态）。 */
type ManualValues = {
  trackingNo: string;
  itemNote: string;
  carrier: string;
  platform: string;
  orderNo: string;
  remark: string;
  manualAmount: string;
  manualCurrency: string;
  manualQty: string;
  manualDate: string;
  manualPrice: string;
  manualFee: string;
  manualFeeCurrency: string;
  moreItems: ItemDraft[];
  parcels: ParcelDraft[];
};

/** 第 1 个包裹就是表单原来那几格 */
const firstParcel = (v: ManualValues): ParcelDraft => ({ trackingNo: v.trackingNo, carrier: v.carrier, itemNote: v.itemNote, qty: v.manualQty, price: v.manualPrice, more: v.moreItems, fee: v.manualFee, feeCurrency: v.manualFeeCurrency });
/** 有别的包裹、别的物品、填了每件多少钱或运费的，一个包裹一个包裹、一样一样地存；不然是空的，照老写法。 */
const parcelList = (v: ManualValues): ParcelDraft[] => (v.parcels.length || v.moreItems.length || v.manualPrice.trim() || v.manualFee.trim() ? [firstParcel(v), ...v.parcels] : []);

/** 上传失败的图片重试时挂到哪一单。 */
type UploadTarget = { orderId: string; orderItemId: string | null; packageId: string | null };

export function AddOrderPanel({
  existingShipments,
  onConfirm,
  apiOnline = false,
  initialMode = "paste",
  headingId = "add-heading",
  onOpenOrder,
}: {
  existingShipments: Shipment[];
  onConfirm: (input: ConfirmedOrderInput) => void | Promise<ConfirmResult | void>;
  apiOnline?: boolean;
  initialMode?: Mode;
  /** Unique when the panel shows on more than one page. */
  headingId?: string;
  /** 存完以后「查看这一单」 */
  onOpenOrder?: (orderId: string, packageId?: string) => void;
}) {
  // v2.25.1 没提交的内容存成草稿（每个放表单的地方一份，用 headingId 区分）
  const draftKey = headingId;
  const [restored] = useState<AddOrderDraft>(() => loadDraft(draftKey) ?? emptyDraft(initialMode));
  const [hadDraft, setHadDraft] = useState(() => draftHasContent(restored));
  const [mode, setMode] = useState<Mode>(restored.mode);
  const [paste, setPaste] = useState(restored.paste);
  const [candidates, setCandidates] = useState<PasteCandidate[]>(restored.candidates);
  const [warnings, setWarnings] = useState<string[]>(restored.warnings);
  const [selectedIdx, setSelectedIdx] = useState(restored.selectedIdx);
  const [aiError, setAiError] = useState("");
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  /** 刚存的那一单；提示换掉时一起收 */
  const [saved, setSaved] = useState<{ orderId: string; packageId?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [sourceId, setSourceId] = useState<string | undefined>(restored.sourceId);
  // v2.32.0 新增订单 · 插入图片（确认写入前只在本机）
  const qc = useQueryClient();
  const [images, setImages] = useState<DraftImage[]>(() => loadImages(draftKey));
  const [retryTarget, setRetryTarget] = useState<UploadTarget | null>(null);
  useEffect(() => {
    saveImages(draftKey, images);
  }, [draftKey, images]);

  // Manual fields
  const [trackingNo, setTrackingNo] = useState(restored.trackingNo);
  const [itemNote, setItemNote] = useState(restored.itemNote);
  const [carrier, setCarrier] = useState(restored.carrier);
  const [platform, setPlatform] = useState(restored.platform);
  const [orderNo, setOrderNo] = useState(restored.orderNo);
  const [remark, setRemark] = useState(restored.remark);
  const [manualAmount, setManualAmount] = useState(restored.manualAmount);
  const [manualCurrency, setManualCurrency] = useState(restored.manualCurrency);
  // v2.48.0 数量、下单日期
  const [manualQty, setManualQty] = useState(restored.manualQty ?? "1");
  const [manualDate, setManualDate] = useState(restored.manualDate ?? todayDay());
  // v3.11.0 一单几个包裹、几样物品：第 1 个用上面那几格，这里是第 2 个起的
  const [manualPrice, setManualPrice] = useState(restored.manualPrice);
  const [manualFee, setManualFee] = useState(restored.manualFee);
  const [manualFeeCurrency, setManualFeeCurrency] = useState(restored.manualFeeCurrency);
  const [moreItems, setMoreItems] = useState<ItemDraft[]>(restored.moreItems);
  const [parcels, setParcels] = useState<ParcelDraft[]>(restored.parcels);
  /** 「每件多少钱」那一格：加过一样就一直在，删回只剩一样也不把填的数藏起来 */
  const [priced, setPriced] = useState(Boolean(restored.manualPrice.trim()));
  /** 刚删掉的第几个包裹；带 item 的是只删了它里面的第几样物品（都从 0 数） */
  const [removed, setRemoved] = useState<{ at: number; parcel: ParcelDraft } | { at: number; item: number; was: ItemDraft } | null>(null);
  const parcelId = useId();
  const focusLast = useRef(false);
  useEffect(() => {
    if (!focusLast.current) return;
    focusLast.current = false;
    document.getElementById(`${parcelId}-${parcels.length}`)?.focus();
  }, [parcelId, parcels.length]);

  const manual: ManualValues = { trackingNo, itemNote, carrier, platform, orderNo, remark, manualAmount, manualCurrency, manualQty, manualDate, manualPrice, manualFee, manualFeeCurrency, moreItems, parcels };
  const allParcels = [firstParcel(manual), ...parcels];
  const draft: AddOrderDraft = {
    mode,
    paste,
    candidates,
    warnings,
    selectedIdx,
    sourceId,
    trackingNo,
    itemNote,
    carrier,
    platform,
    orderNo,
    remark,
    manualAmount,
    manualCurrency,
    manualQty,
    manualDate,
    manualPrice,
    manualFee,
    manualFeeCurrency,
    moreItems,
    parcels,
  };
  const draftJson = JSON.stringify(draft);
  useEffect(() => {
    saveDraft(draftKey, JSON.parse(draftJson) as AddOrderDraft);
  }, [draftKey, draftJson]);
  const hasContent = draftHasContent(draft) || images.length > 0;

  function resetManual() {
    setTrackingNo("");
    setItemNote("");
    setCarrier("");
    setPlatform("");
    setOrderNo("");
    setRemark("");
    setManualAmount("");
    setManualCurrency("");
    setManualQty("1");
    setManualDate(todayDay());
    setManualPrice("");
    setManualFee("");
    setManualFeeCurrency("");
    setMoreItems([]);
    setPriced(false);
    setParcels([]);
    setRemoved(null);
  }

  function addParcel() {
    focusLast.current = true;
    setPriced(true);
    setParcels((prev) => [...prev, EMPTY_PARCEL]);
    setRemoved(null);
  }

  /** i：第几个包裹，0 是表单原来那几格 */
  function changeParcel(i: number, patch: Partial<ParcelDraft>) {
    // 价格里写了币种（「$12」），整单还没选的就跟着选上
    const wrote = manualCurrency ? null : [patch, ...(patch.more ?? [])].map((it) => (it.price ? parseAmountText(it.price)?.currency : null)).find(Boolean);
    if (wrote) setManualCurrency(wrote);
    if (i > 0) {
      setParcels((prev) => prev.map((p, n) => (n === i - 1 ? { ...p, ...patch } : p)));
      return;
    }
    if (patch.trackingNo !== undefined) setTrackingNo(patch.trackingNo);
    if (patch.carrier !== undefined) setCarrier(patch.carrier);
    if (patch.itemNote !== undefined) setItemNote(patch.itemNote);
    if (patch.qty !== undefined) setManualQty(patch.qty);
    if (patch.price !== undefined) setManualPrice(patch.price);
    if (patch.fee !== undefined) setManualFee(patch.fee);
    if (patch.feeCurrency !== undefined) setManualFeeCurrency(patch.feeCurrency);
    if (patch.more === undefined) return;
    setMoreItems(patch.more);
    if (patch.more.length) setPriced(true);
  }

  /** 删掉第 i 个包裹里的第 n 样；第一样删掉，第二样顶上来 */
  function removeItem(i: number, n: number) {
    const items = itemsOf(allParcels[i]!);
    const was = items[n]!;
    setRemoved(itemTyped(was) ? { at: i, item: n, was } : null);
    changeParcel(i, withItems(items.filter((_, k) => k !== n)));
  }

  function removeParcel(i: number) {
    const parcel = parcels[i - 1]!;
    setRemoved(parcelTyped(parcel) ? { at: i, parcel } : null);
    setParcels((prev) => prev.filter((_, n) => n !== i - 1));
  }

  function putBack() {
    if (!removed) return;
    if ("item" in removed) {
      const items = itemsOf(allParcels[removed.at]!);
      changeParcel(removed.at, withItems([...items.slice(0, removed.item), removed.was, ...items.slice(removed.item)]));
    } else setParcels((prev) => [...prev.slice(0, removed.at - 1), removed.parcel, ...prev.slice(removed.at - 1)]);
    setRemoved(null);
  }

  function clearAll() {
    const e = emptyDraft(mode);
    setPaste(e.paste);
    setCandidates(e.candidates);
    setWarnings(e.warnings);
    setSelectedIdx(0);
    setSourceId(undefined);
    resetManual();
    setError("");
    setOk("");
    setSaved(null);
    setAiError("");
    setHadDraft(false);
    clearDraft(draftKey);
    for (const im of images) URL.revokeObjectURL(im.preview);
    setImages([]);
    setRetryTarget(null);
  }

  /**
   * 把本机的图片传到刚写入的订单（一张一张，带进度）。失败的留在列表里标「没传上」，
   * 可以「重试上传」；成功的从列表里拿掉。返回失败的张数和第一条原因。
   */
  async function uploadImages(target: UploadTarget, list: DraftImage[] = images): Promise<{ failed: number; reason: string }> {
    const todo = list.filter((im) => im.status !== "done");
    const mainKey = mainKeyOf(list);
    let failed = 0;
    let reason = "";
    for (const im of todo) {
      setImages((prev) => prev.map((x) => (x.key === im.key ? { ...x, status: "uploading", progress: 0, error: undefined } : x)));
      try {
        const prepared = im.prepared ?? (await prepareImage(im.file, ORDER_EDGE));
        await uploadImage(
          {
            orderId: target.orderId,
            orderItemId: im.kind === "product" ? target.orderItemId : null,
            packageId: im.kind === "label" ? target.packageId : null,
            kind: im.kind,
            fileName: im.name,
            isMain: im.key === mainKey,
            source: im.source,
            ...prepared,
          },
          (p) => setImages((prev) => prev.map((x) => (x.key === im.key ? { ...x, progress: p } : x))),
        );
        URL.revokeObjectURL(im.preview);
        setImages((prev) => prev.filter((x) => x.key !== im.key));
      } catch (err) {
        failed += 1;
        const why = err instanceof Error ? err.message : String(err);
        reason ||= why;
        setImages((prev) => prev.map((x) => (x.key === im.key ? { ...x, status: "failed", error: why } : x)));
      }
    }
    void qc.invalidateQueries({ queryKey: MAIN_THUMBS_KEY });
    void qc.invalidateQueries({ queryKey: imagesKey(target.orderId) });
    return { failed, reason };
  }

  async function retryUpload() {
    if (!retryTarget || saving) return;
    setSaving(true);
    setError("");
    const r = await uploadImages(retryTarget);
    setSaving(false);
    if (r.failed) setError(`还有 ${r.failed} 张图片没传上：${r.reason}`);
    else {
      setRetryTarget(null);
      setOk("图片都已上传。");
    }
  }

  const selected = candidates[selectedIdx];
  const duplicates = useMemo(
    () => (selected ? findDuplicateShipments(selected, existingShipments) : []),
    [selected, existingShipments],
  );

  const guessed = guessCarrier(trackingNo);

  function runHeuristic() {
    setError("");
    setOk("");
    setSaved(null);
    setAiError("");
    const result = parsePasteHeuristic(paste);
    setCandidates(result.candidates);
    setWarnings(result.warnings);
    setSelectedIdx(0);
    const record = savePasteSource(paste, {
      engine: result.engine,
      count: result.candidates.length,
    });
    setSourceId(record.id);
    if (!result.candidates.length) {
      setError(result.warnings.join("；") || "未能识别，请改手动填写");
    }
  }

  async function tryAiThenFallback() {
    setAiError("");
    try {
      const res = await boardFetch("/api/parse-paste", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: paste, preferAi: true }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setAiError(data.message || "AI 识别不可用");
        runHeuristic();
        return;
      }
      setAiError("AI 返回了意外成功但未实现模型适配，已改用启发式。");
      runHeuristic();
    } catch {
      setAiError("无法连接识别服务，已改用本地启发式。");
      runHeuristic();
    }
  }

  function updateSelected(patch: Partial<PasteCandidate>) {
    setCandidates((prev) =>
      prev.map((c, i) => (i === selectedIdx ? { ...c, ...patch } : c)),
    );
  }

  function removeSelected() {
    setCandidates((prev) => prev.filter((_, i) => i !== selectedIdx));
    setSelectedIdx(0);
  }

  async function confirmCreate(linkExisting?: boolean, override?: { v: ManualValues; imgs: DraftImage[] }) {
    setError("");
    setOk("");
    setSaved(null);
    if (saving) return;
    try {
      if (mode === "manual" || override) {
        const v: ManualValues = override?.v ?? manual;
        const imgs = override?.imgs ?? images;
        const list = parcelList(v);
        if (!list.length && !v.itemNote.trim()) {
          setError("请填写物品名称");
          return;
        }
        const money = v.manualAmount.trim() ? parseAmountText(v.manualAmount) : null;
        if (v.manualAmount.trim() && !money) {
          setError(`金额「${v.manualAmount}」看不出是多少，请只写一个数字`);
          return;
        }
        const qtyText = v.manualQty.trim();
        const qty = qtyText ? Number(qtyText) : 1;
        if (!list.length && (!Number.isInteger(qty) || qty < 1 || qty > 9999)) {
          setError(`数量「${v.manualQty}」不对，请填 1 到 9999 的整数`);
          return;
        }
        const many = list.length ? readParcels(list, v.manualCurrency || money?.currency) : null;
        if (many && !many.ok) {
          setError(many.message);
          return;
        }
        // 没填实付、每件都填了价的，整单就是加起来的数
        const total = list.length ? parcelsTotal(list) : null;
        const hasMoney = Boolean(money) || list.some((p) => itemsOf(p).some((it) => it.price.trim()));
        const orderedAt = v.manualDate.trim() ? parseOrderedAt(v.manualDate) : null;
        if (v.manualDate.trim() && !orderedAt) {
          setError(`下单日期「${v.manualDate}」看不懂，请从日历里选`);
          return;
        }
        if (imgs.some((im) => im.status === "processing")) {
          setError("图片还在处理，稍等一下再写入");
          return;
        }
        if (retryTarget) {
          setError("上一单还有图片没传上：先点「重试上传」，或移除那几张");
          return;
        }
        setSaving(true);
        const result = await onConfirm({
          amount: money?.amount ?? (total == null ? undefined : String(total)),
          currency: hasMoney ? v.manualCurrency || money?.currency || many?.currency || undefined : undefined,
          trackingNo: normalizeTrackingNo(v.trackingNo),
          itemNote: v.itemNote,
          carrier: v.carrier.trim() || guessCarrier(v.trackingNo)?.name,
          platform: v.platform.trim() || undefined,
          orderNo: v.orderNo.trim() || undefined,
          remark: v.remark.trim() || undefined,
          quantity: qty,
          orderedAt: orderedAt ?? undefined,
          parcels: many?.parcels.map((p) => ({
            trackingNo: p.trackingNo ?? "",
            carrier: p.carrier || undefined,
            fee: p.fee,
            items: p.items.map((it) => ({ name: it.name, quantity: it.quantity, unitPrice: it.unitPrice ?? undefined })),
          })),
        });
        if (result && !result.ok) {
          // Keep what was typed: nothing was saved, so the user can retry.
          setError(result.message);
          return;
        }
        if (result?.orderId) setSaved({ orderId: result.orderId, packageId: result.packageId ?? undefined });
        resetManual();
        const pending = imgs.filter((im) => im.status !== "done");
        if (pending.length && result?.orderId) {
          const target: UploadTarget = {
            orderId: result.orderId,
            orderItemId: result.orderItemId ?? null,
            packageId: result.packageId ?? null,
          };
          setOk(`${result.message || "已保存。"} 正在上传 ${pending.length} 张图片…`);
          const up = await uploadImages(target, imgs);
          if (up.failed) {
            setRetryTarget(target);
            setOk(result.message || "已保存。");
            setError(`订单已写入，但有 ${up.failed} 张图片没传上：${up.reason}。可以点「重试上传」，不影响已传好的图片。`);
          } else {
            setOk(`${result.message || "已保存。"} 图片 ${pending.length} 张已上传。`);
          }
          return;
        }
        if (pending.length) {
          setOk(`${result?.message || "已保存。"} 图片没有上传（没拿到订单编号），请到运单详情里添加。`);
          return;
        }
        setOk(result?.message || "已保存。");
        return;
      }
      if (!selected) {
        setError("请先识别并选择一个候选");
        return;
      }
      if (linkExisting && duplicates[0]) {
        setOk(
          `请到明细中编辑已有记录「${duplicates[0].name}」。未自动合并。`,
        );
        return;
      }
      // v2.4.0: check the loose fields here, so a range like
      // "2026-12-10～12-12" is a message on the form, not a server error.
      const amountRaw = selected.amountText ?? (selected.amount !== undefined ? String(selected.amount) : "");
      const money = amountRaw.trim() ? parseAmountText(amountRaw) : null;
      if (amountRaw.trim() && !money) {
        setError(`金额「${amountRaw}」看不出是多少，请只写一个数字`);
        return;
      }
      const orderedAt = selected.orderedAt?.trim() ? parseOrderedAt(selected.orderedAt) : null;
      if (selected.orderedAt?.trim() && !orderedAt) {
        setError(`下单时间「${selected.orderedAt}」看不懂，请写成 2026-12-05`);
        return;
      }
      const eta = selected.eta?.trim() ? parseLooseDay(selected.eta) : null;
      if (selected.eta?.trim() && !eta) {
        setError(`预计送达「${selected.eta}」看不懂，请写成 2026-12-10`);
        return;
      }
      setSaving(true);
      const result = await onConfirm({
        trackingNo: selected.trackingNo,
        itemNote:
          selected.itemName ||
          [selected.platform, selected.orderNo || selected.trackingNo]
            .filter(Boolean)
            .join("｜"),
        carrier: selected.carrier,
        platform: selected.platform,
        orderNo: selected.orderNo,
        orderedAt: orderedAt ?? undefined,
        currency: money ? selected.currency || money.currency || undefined : undefined,
        amount: money?.amount,
        eta: eta ?? undefined,
        status: selected.statusHint,
        sourcePasteId: sourceId,
        allowDuplicateTracking: false,
      });
      if (result && !result.ok) {
        setError(result.message);
        return;
      }
      setOk(result?.message || "已确认写入订单/包裹。");
      if (result?.orderId) setSaved({ orderId: result.orderId, packageId: result.packageId ?? undefined });
      setCandidates((prev) => prev.filter((_, i) => i !== selectedIdx));
      setSelectedIdx(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  /**
   * v2.33.0 截图识别的结果：勾选的项填进手动填写，截图作为「订单截图」加进图片列表；
   * submit 时直接写入台账（物品名称没认出来就停在手动填写，请补上）。
   */
  async function handleOcrFill(vals: OcrFillValues, shot: { file: File; source: "upload" | "paste" }, submit: boolean): Promise<boolean> {
    setError("");
    setOk("");
    setSaved(null);
    let imgs = images;
    let note = "";
    const hash = await fileHash(shot.file).catch(() => `${shot.file.name}:${shot.file.size}`);
    if (!images.some((im) => im.hash === hash)) {
      if (images.length >= ORDER_MAX_IMAGES) {
        note = `图片已满 ${ORDER_MAX_IMAGES} 张，截图没有加进去。`;
      } else {
        try {
          const prepared = await prepareImage(shot.file, ORDER_EDGE);
          const d: DraftImage = {
            key: nextKey(),
            file: shot.file,
            name: shot.file.name || "订单截图.png",
            size: shot.file.size,
            preview: URL.createObjectURL(shot.file),
            kind: "order_shot",
            source: shot.source,
            hash,
            status: "ready",
            progress: 0,
            prepared,
          };
          imgs = [...images, d];
          setImages(imgs);
        } catch (err) {
          note = `截图没能加进图片：${err instanceof Error ? err.message : String(err)}。`;
        }
      }
    }
    const platformVal = vals.platform && vals.platform !== "其他平台" ? vals.platform : undefined;
    const next: ManualValues = {
      trackingNo: vals.trackingNo ?? trackingNo,
      itemNote: vals.itemName ?? itemNote,
      carrier,
      platform: platformVal ?? platform,
      orderNo: vals.orderNo ?? orderNo,
      remark,
      manualAmount: vals.amount ?? manualAmount,
      manualCurrency: vals.amount !== undefined ? vals.currency ?? "" : manualCurrency,
      manualQty,
      manualDate,
      manualPrice,
      manualFee,
      manualFeeCurrency,
      moreItems,
      parcels,
    };
    setTrackingNo(next.trackingNo);
    setItemNote(next.itemNote);
    setPlatform(next.platform);
    setOrderNo(next.orderNo);
    setManualAmount(next.manualAmount);
    setManualCurrency(next.manualCurrency);
    if (!submit) {
      setMode("manual");
      setOk(`已填入识别结果，核对后点「保存并跟踪」。${note}`);
      return true;
    }
    if (!next.itemNote.trim()) {
      setMode("manual");
      setError(`物品名称没认出来：其他项已填入，补上物品名称再点「保存并跟踪」。${note}`);
      return true;
    }
    if (parcels.length || moreItems.length) {
      setMode("manual");
      setError(`手动填写里这一单有 ${parcels.length ? `${parcels.length + 1} 个包裹` : `${moreItems.length + 1} 样物品`}：识别结果已填进第 1 ${parcels.length ? "个" : "样"}，核对后再点「保存并跟踪」。${note}`);
      return true;
    }
    await confirmCreate(false, { v: next, imgs });
    if (note) setOk((m) => `${m} ${note}`.trim());
    return true;
  }

  function handleManualSubmit(e: FormEvent) {
    e.preventDefault();
    void confirmCreate();
  }

  const list = parcelList(manual);
  const sum = totalNote(list, manualAmount, manualCurrency);
  const orderNoField = (
    <label className="field">
      <span>订单号（可选）</span>
      <input
        value={orderNo}
        onChange={(e) => setOrderNo(e.target.value)}
        autoComplete="off"
      />
    </label>
  );
  const platformField = (
    <label className="field">
      <span>购物平台（可选）</span>
      <input
        value={platform}
        onChange={(e) => setPlatform(e.target.value)}
        placeholder="Amazon.co.jp / Buy&Ship…"
        autoComplete="off"
      />
    </label>
  );
  const amountField = (
    <AmountCurrencyInput
      id="manual-amount"
      label={list.length ? "金额（整单实付，可选）" : "金额（可选）"}
      amount={manualAmount}
      currency={manualCurrency}
      onChange={(next) => {
        setManualAmount(next.amount);
        setManualCurrency(next.currency);
      }}
    />
  );
  const dateField = (
    <label className="field">
      <span>下单日期（可选）</span>
      <input
        type="date"
        value={manualDate}
        max={todayDay()}
        onChange={(e) => setManualDate(e.target.value)}
        aria-label="下单日期"
      />
      {manualDate !== todayDay() ? (
        <button type="button" className="field-hint field-link" onClick={() => setManualDate(todayDay())}>
          改回今天
        </button>
      ) : (
        <span className="field-hint">默认今天；清空表示不记日期</span>
      )}
    </label>
  );

  return (
    <section className="section add-section" aria-labelledby={headingId}>
      <div className="section-label">
        <h2 id={headingId}>新增订单</h2>
        <p>
          粘贴识别或手动填写；确认前不会写入
          {apiOnline ? " · 确认后写入服务端台账" : " · 服务端离线，暂时不能录入"}
        </p>
      </div>

      <div className="mode-tabs" role="tablist" aria-label="录入方式">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "paste"}
          className={mode === "paste" ? "tab active" : "tab"}
          onClick={() => setMode("paste")}
        >
          粘贴识别
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "manual"}
          className={mode === "manual" ? "tab active" : "tab"}
          onClick={() => setMode("manual")}
        >
          手动填写
        </button>
      </div>

      {hasContent ? (
        <p className="add-draft-note" role="status">
          <span>{hadDraft ? "已恢复上次没提交的内容。" : "没提交的内容会先留着，切到别的页面再回来也还在。"}</span>
          <button type="button" className="btn-ghost btn-sm" onClick={clearAll}>
            清空
          </button>
        </p>
      ) : null}

      {mode === "paste" ? (
        <div className="paste-panel">
          <label className="field">
            <span>粘贴订单 / 物流文本</span>
            <textarea
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              rows={6}
              placeholder="可粘贴邮件、购物平台页面或聊天记录。系统不会编造未出现的字段。"
            />
          </label>
          <ScreenshotOcr draftKey={draftKey} active={mode === "paste"} disabled={saving || !apiOnline} onFill={handleOcrFill} />
          <div className="add-actions">
            <button
              type="button"
              className="btn-primary"
              onClick={runHeuristic}
              disabled={!paste.trim()}
            >
              识别
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={tryAiThenFallback}
              disabled={!paste.trim()}
            >
              尝试 AI 识别
            </button>
          </div>
          {aiError ? (
            <p className="form-msg form-msg-warn" role="status">
              {aiError}
            </p>
          ) : null}
          {warnings.length ? (
            <ul className="warn-list">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}

          {candidates.length > 0 ? (
            <div className="candidate-board">
              <div className="candidate-list" role="list">
                {candidates.map((c, i) => (
                  <button
                    key={c.id}
                    type="button"
                    role="listitem"
                    className={
                      i === selectedIdx
                        ? "candidate-card active"
                        : "candidate-card"
                    }
                    onClick={() => setSelectedIdx(i)}
                  >
                    <strong>
                      {c.platform || "未知平台"} ·{" "}
                      {c.orderNo || c.trackingNo || "待补全"}
                    </strong>
                    <span>{c.itemName || c.rawSnippet.slice(0, 48)}</span>
                  </button>
                ))}
              </div>

              {selected ? (
                <div className="candidate-edit">
                  <div className="field-grid">
                    {(
                      [
                        ["platform", "购物平台", selected.platform],
                        ["orderNo", "订单号", selected.orderNo],
                        ["orderedAt", "下单时间", selected.orderedAt],
                        ["itemName", "商品名称", selected.itemName],
                        [
                          "quantity",
                          "数量",
                          selected.quantity !== undefined
                            ? String(selected.quantity)
                            : "",
                        ],
                        ["carrier", "承运商", selected.carrier],
                        ["trackingNo", "运单号", selected.trackingNo],
                        ["statusHint", "物流状态", selected.statusHint],
                        ["eta", "预计送达", selected.eta],
                      ] as const
                    ).map(([key, label, value]) => (
                      <label key={key} className="field">
                        <span>
                          {label}
                          {selected.fieldStatus[key] === "pending_confirm" ? (
                            <em className="pending-tag">待确认</em>
                          ) : null}
                          {selected.fieldStatus[key] === "empty" ? (
                            <em className="empty-tag">空</em>
                          ) : null}
                        </span>
                        <input
                          value={value || ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (key === "quantity") {
                              const n = Number(v);
                              updateSelected({
                                quantity: v.trim() === "" || !Number.isFinite(n) ? undefined : n,
                              });
                            } else {
                              updateSelected({
                                [key]: v,
                              } as Partial<PasteCandidate>);
                            }
                          }}
                        />
                        {(key === "orderedAt" || key === "eta") && value?.trim() && !parseLooseDay(value) ? (
                          <span className="field-hint field-hint-error">看不懂这个日期，请写成 2026-12-05</span>
                        ) : null}
                      </label>
                    ))}
                    <AmountCurrencyInput
                      id={`cand-amount-${selected.id}`}
                      amount={selected.amountText ?? (selected.amount !== undefined && Number.isFinite(selected.amount) ? String(selected.amount) : "")}
                      currency={selected.currency || ""}
                      tag={
                        selected.fieldStatus.amount === "pending_confirm" || selected.fieldStatus.currency === "pending_confirm" ? (
                          <em className="pending-tag">待确认</em>
                        ) : selected.fieldStatus.amount === "empty" ? (
                          <em className="empty-tag">空</em>
                        ) : null
                      }
                      onChange={(next) => {
                        const p = next.amount.trim() ? parseAmountText(next.amount) : null;
                        updateSelected({
                          amountText: next.amount,
                          amount: p ? Number(p.amount) : undefined,
                          currency: next.currency || undefined,
                        });
                      }}
                    />
                  </div>

                  {duplicates.length > 0 ? (
                    <div className="dup-box" role="status">
                      <p>可能重复的订单（不会自动合并）：</p>
                      <ul>
                        {duplicates.map((d) => (
                          <li key={d.shipmentId}>
                            {d.name} — {d.detail}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className="add-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={saving}
                      onClick={() => void confirmCreate(false)}
                    >
                      {saving ? "写入中…" : "确认创建新订单"}
                    </button>
                    {duplicates.length > 0 ? (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={saving}
                        onClick={() => void confirmCreate(true)}
                      >
                        关联已有（不自动改写）
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={saving}
                      onClick={removeSelected}
                    >
                      删除此候选
                    </button>
                  </div>
                  <p className="field-hint">
                    原始粘贴已保存为来源记录
                    {sourceId ? `（${sourceId.slice(0, 12)}…）` : ""}；截图识别暂未实现。
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <form className="add-form" onSubmit={handleManualSubmit}>
          {parcels.length ? (
            <>
              {orderNoField}
              {platformField}
              {dateField}
              {amountField}
              {list.map((p, i) => (
                <NewParcelBlock
                  key={i}
                  index={i}
                  value={p}
                  currency={manualCurrency}
                  sameAs={sameNumberAt(list, i)}
                  numberId={`${parcelId}-${i}`}
                  onChange={(patch) => changeParcel(i, patch)}
                  onRemove={i ? () => removeParcel(i) : undefined}
                  onRemoveItem={(n) => removeItem(i, n)}
                />
              ))}
            </>
          ) : (
            <>
              <label className="field">
                <span>运单号</span>
                <input
                  value={trackingNo}
                  onChange={(e) => setTrackingNo(e.target.value)}
                  placeholder="例如 1234567890 或 SF1234567890"
                  autoComplete="off"
                />
                {guessed ? (
                  <span className="field-hint">识别为 {guessed.name}</span>
                ) : null}
              </label>
              {orderNoField}
              {platformField}
              <label className="field">
                <span>承运商（可选）</span>
                <input
                  value={carrier}
                  onChange={(e) => setCarrier(e.target.value)}
                  placeholder={guessed?.name || "DHL / 顺丰 / ECMS…"}
                  autoComplete="off"
                />
              </label>
              {amountField}
              <FreightInput id="manual-fee" fee={manualFee} feeCurrency={manualFeeCurrency} currency={manualCurrency} onChange={(patch) => changeParcel(0, patch)} />
              {dateField}
              <NewItemRows
                items={itemsOf(allParcels[0]!)}
                currency={manualCurrency}
                priced={priced || moreItems.length > 0}
                idBase={`${parcelId}-0-item`}
                placeholder="例如 Whoop 表带"
                onChange={(items) => changeParcel(0, withItems(items))}
                onRemove={(n) => removeItem(0, n)}
              />
            </>
          )}
          {sum ? (
            <p className={sum.warn ? "add-parcel-sum warn" : "add-parcel-sum"} role="status">
              {sum.text}
            </p>
          ) : null}
          <div className="add-parcel-more">
            {allParcels.length < MAX_PARCELS ? (
              <button type="button" className="btn-secondary btn-sm" onClick={addParcel}>
                {parcels.length ? "＋ 再加一个包裹" : "＋ 这一单还有别的包裹"}
              </button>
            ) : (
              <span className="field-hint">一单最多 {MAX_PARCELS} 个包裹</span>
            )}
            {removed ? (
              <span className="field-hint" role="status">
                {"item" in removed ? `「${removed.was.itemNote.trim() || `第 ${removed.item + 1} 样物品`}」删掉了` : `第 ${removed.at + 1} 个包裹删掉了`}
                <button type="button" className="btn-ghost btn-sm" onClick={putBack}>
                  撤销
                </button>
              </span>
            ) : null}
          </div>
          <label className="field field-wide">
            <span>备注（可选）</span>
            <textarea
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
              rows={2}
              maxLength={2000}
              placeholder="例如 送朋友的 / 转 DHL 清关 / 记得开票"
            />
            <span className="field-hint">只有你会改；邮件同步和导入不会覆盖。之后可在订单详情里修改。</span>
          </label>
          <div className="field field-wide">
            <OrderImagePicker entries={images} setEntries={setImages} disabled={saving || !apiOnline} pasteActive={mode === "manual"} />
            {parcels.length ? (
              <span className="field-hint">商品图、面单会放在第 1 个包裹上；别的包裹的，存好后到运单详情里加。</span>
            ) : moreItems.length ? (
              <span className="field-hint">商品图会放在第 1 样物品上；别的物品的，存好后到运单详情里加。</span>
            ) : null}
          </div>
          <div className="add-actions">
            {retryTarget ? (
              <button type="button" className="btn-secondary" disabled={saving} onClick={() => void retryUpload()}>
                重试上传（{images.filter((im) => im.status === "failed").length} 张）
              </button>
            ) : null}
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? "写入中…" : "保存并跟踪"}
            </button>
          </div>
        </form>
      )}

      {error ? (
        <p className="form-msg form-msg-error" role="alert">
          {error}
        </p>
      ) : null}
      {ok ? (
        <p className="form-msg form-msg-ok" role="status">
          {ok}
          {saved && onOpenOrder ? (
            <button type="button" className="btn-secondary btn-sm add-form-view" onClick={() => onOpenOrder(saved.orderId, saved.packageId)}>
              查看这一单
            </button>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
