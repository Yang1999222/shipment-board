import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { TRADE_KEY } from "../lib/stockApi.ts";

const SalesImportDialog = lazy(() => import("./SalesImportDialog.tsx").then((m) => ({ default: m.SalesImportDialog })));

/** 卖出页右上角的「导入平台表格」：点开才加载弹窗，导完刷新库存、卖出和首页。 */
export function SalesImportButton() {
  const [open, setOpen] = useState(false);
  const client = useQueryClient();
  return (
    <>
      <button type="button" className="btn-secondary" onClick={() => setOpen(true)}>导入平台表格</button>
      {open ? (
        <Suspense fallback={null}>
          <SalesImportDialog open onClose={() => setOpen(false)} onImported={() => void client.invalidateQueries({ queryKey: TRADE_KEY })} />
        </Suspense>
      ) : null}
    </>
  );
}
