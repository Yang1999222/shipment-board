import type { Route } from "../http/router.ts";
import { backupRoutes } from "./backups.ts";
import { fxRoutes } from "./fx.ts";
import { ledgerRoutes } from "./ledger.ts";
import { mailInboxRoutes } from "./mailInbox.ts";
import { mailRoutes } from "./mail.ts";
import { membersRoutes } from "./members.ts";
import { opsRoutes } from "./ops.ts";
import { duplicateRoutes } from "./duplicates.ts";
import { ordersRoutes } from "./orders.ts";
import { packagesRoutes } from "./packages.ts";
import { providerRoutes } from "./providers.ts";
import { reviewRoutes } from "./review.ts";
import { settingsRoutes } from "./settings.ts";
import { mailSettingsRoutes } from "./mailSettings.ts";
import { googleRoutes } from "./google.ts";
import { taskLinkRoutes } from "./taskLinks.ts";
import { forwardingRoutes } from "./forwarding.ts";
import { consolidationRoutes } from "./consolidations.ts";
import { tagRoutes } from "./tags.ts";
import { warehouseRoutes } from "./warehouses.ts";
import { etaRoutes } from "./eta.ts";
import { categoryRoutes } from "./categories.ts";
import { transitMapRoutes } from "./transitMap.ts";
import { placeRoutes } from "./places.ts";
import { imageRoutes } from "./images.ts";
import { tableImportRoutes } from "./tableImport.ts";
import { syncRoutes } from "./sync.ts";
import { tasksRoutes } from "./tasks.ts";
import { taskSyncRoutes } from "./taskSync.ts";
import { trackRoutes } from "./track.ts";
import { trashRoutes } from "./trash.ts";
import { aiRoutes } from "./ai.ts";
import { aiStockRoutes } from "./aiStock.ts";
import { stockRoutes } from "./stock.ts";
import { salesChannelRoutes } from "./salesChannels.ts";
import { salesImportRoutes } from "./salesImport.ts";
import { brandRoutes } from "./brands.ts";
import { forwarderFeeRoutes } from "./forwarderFees.ts";
import { refundMailRoutes } from "./refundMails.ts";
import { tidyRoutes } from "./tidy.ts";
import { tidyNamesRoutes } from "./tidyNames.ts";

/**
 * Every API route. Patterns are disjoint per method, so order only matters
 * for handlers that return without responding (they fall through).
 */
export const ROUTES: readonly Route[] = [
  ...opsRoutes,
  ...tidyRoutes,
  ...refundMailRoutes,
  ...mailInboxRoutes,
  ...mailRoutes,
  ...trackRoutes,
  ...providerRoutes,
  ...settingsRoutes,
  ...mailSettingsRoutes,
  ...googleRoutes,
  ...taskLinkRoutes,
  ...forwardingRoutes,
  ...consolidationRoutes,
  ...tagRoutes,
  ...trashRoutes,
  ...aiRoutes,
  ...aiStockRoutes,
  ...warehouseRoutes,
  ...etaRoutes,
  ...categoryRoutes,
  ...transitMapRoutes,
  ...placeRoutes,
  ...imageRoutes,
  ...tableImportRoutes,
  ...membersRoutes,
  ...backupRoutes,
  ...fxRoutes,
  ...duplicateRoutes,
  ...ordersRoutes,
  ...packagesRoutes,
  ...tasksRoutes,
  ...taskSyncRoutes,
  ...reviewRoutes,
  ...ledgerRoutes,
  ...syncRoutes,
  ...stockRoutes,
  ...salesChannelRoutes,
  ...salesImportRoutes,
  ...brandRoutes,
  ...forwarderFeeRoutes,
  ...tidyNamesRoutes,
];
