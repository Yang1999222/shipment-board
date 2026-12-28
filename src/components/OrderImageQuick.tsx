import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { kindLabel } from "../lib/imagesApi.ts";
import { fetchServerOrderDetail } from "../lib/ordersApi.ts";
import { AddImagesDialog } from "./AddImagesDialog.tsx";
import { ImageLightbox } from "./ImageLightbox.tsx";
import { useOrderImages } from "./useOrderImages.ts";

export type ImageTarget = { mode: "view" | "add"; orderId: string; name: string; packageId?: string | null; imageId?: string; /** 分过的包裹：只看它装的这几样的图，加图也加给它们 */ itemIds?: string[] };

/** 在列表里直接看一单的图、给它加图（v3.3.0），不用先打开详情；大图和添加窗口与运单详情同一套。 */
export function OrderImageQuick({ target, onClose, onError }: { target: ImageTarget; onClose: () => void; onError: (text: string) => void }) {
  const { orderId, name, packageId, mode, itemIds } = target;
  const { images: all, loading, error, refresh, makeMain, setKind, remove } = useOrderImages(orderId);
  const images = useMemo(() => (itemIds ? all.filter((i) => !i.orderItemId || itemIds.includes(i.orderItemId) || i.id === target.imageId) : all), [all, itemIds, target.imageId]);
  const detail = useQuery({
    queryKey: ["order-detail", orderId],
    queryFn: () => fetchServerOrderDetail(orderId),
    staleTime: 15_000,
    enabled: mode === "add",
  });
  const items = useMemo(
    () => ((detail.data?.items || []) as { id: string; name: string; cancelled?: boolean }[]).filter((i) => !i.cancelled).map((i) => ({ id: i.id, name: i.name })),
    [detail.data],
  );
  const failed = error || (mode === "add" ? (detail.error as Error | null) : null);
  useEffect(() => {
    if (!failed) return;
    onError(`打不开「${name}」的图片：${failed.message}`);
    onClose();
  }, [failed, name, onError, onClose]);

  if (loading || failed) return null;
  if (mode === "view") {
    const start = images.find((i) => i.id === target.imageId) ?? images[0];
    return (
      <ImageLightbox
        images={images}
        startId={start?.id ?? ""}
        caption={(img) => (img.kind === "product" ? name : `${name} · ${kindLabel(img.kind)}`)}
        onClose={onClose}
        onSetMain={makeMain}
        onSetKind={setKind}
        onDelete={remove}
      />
    );
  }
  if (!detail.data) return null;
  return (
    <AddImagesDialog
      title={name}
      orderId={orderId}
      orderNo={detail.data.orderNo}
      items={items}
      packages={(detail.data.packages || []).map((p) => ({ id: p.id, trackingNo: p.trackingNo }))}
      initial={{ kind: "product", packageId, orderItemId: itemIds?.[0] }}
      existing={all}
      onClose={onClose}
      onAdded={refresh}
    />
  );
}
