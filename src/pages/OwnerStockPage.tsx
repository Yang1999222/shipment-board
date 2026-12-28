import type { ComponentProps } from "react";
import { DeleteShipmentsDialog } from "../components/DeleteShipmentsDialog.tsx";
import { StockPage } from "./StockPage.tsx";

/** 老板用的库存页：带上删除框。帮手直接用 StockPage，不下载这一块。 */
export const OwnerStockPage = (props: Omit<ComponentProps<typeof StockPage>, "DeleteDialog">) => <StockPage {...props} DeleteDialog={DeleteShipmentsDialog} />;
