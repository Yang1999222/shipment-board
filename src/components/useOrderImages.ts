import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { deleteImage, fetchOrderImages, imagesKey, MAIN_THUMBS_KEY, setImageKind, setMainImage, type ImageKind, type OrderImage } from "../lib/imagesApi.ts";

/** 一单的图片（运单详情和订单详情抽屉共用一份缓存），外加设主图、改类别、删除后刷新。 */
export function useOrderImages(orderId: string | null | undefined) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: imagesKey(orderId || ""),
    queryFn: () => fetchOrderImages(orderId!),
    enabled: Boolean(orderId),
    staleTime: 30_000,
  });
  const refresh = useCallback(() => {
    if (!orderId) return;
    void qc.invalidateQueries({ queryKey: imagesKey(orderId) });
    // 各个列表的缩略图也换成新的主图
    void qc.invalidateQueries({ queryKey: MAIN_THUMBS_KEY });
  }, [qc, orderId]);
  const makeMain = useCallback(
    async (img: OrderImage) => {
      await setMainImage(img.id);
      refresh();
    },
    [refresh],
  );
  const setKind = useCallback(
    async (img: OrderImage, kind: ImageKind) => {
      await setImageKind(img.id, kind);
      refresh();
    },
    [refresh],
  );
  const remove = useCallback(
    async (img: OrderImage) => {
      await deleteImage(img.id);
      refresh();
    },
    [refresh],
  );
  return { images: q.data || [], loading: q.isLoading, error: q.error as Error | null, refresh, makeMain, setKind, remove };
}
