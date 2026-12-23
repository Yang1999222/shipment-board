// Public surface of the mailIngest service; implementation lives in ./mailIngest/.
export { mailPublicStatus, classifySourceMail } from "./mailIngest/config.ts";
export type { MailPublicStatus } from "./mailIngest/config.ts";
export { listSourceRecords, getSourceRecord, listUnprocessedSourceIds, sweepUnprocessedSources, mailDayCounts } from "./mailIngest/sourceStore.ts";
export { SOURCE_PROCESSING_LEASE_MS, processSourceRecord } from "./mailIngest/process.ts";
export { syncMailInbox, countMailWindow, resetMailCountCache } from "./mailIngest/imapSync.ts";
export { splitImportBlocks, importManualSources } from "./mailIngest/manualImport.ts";
export type { ManualImportItem } from "./mailIngest/manualImport.ts";
export { MAIL_PULL_RANGES } from "./mailIngest/imapSync.ts";
export type { MailPullRange, MailboxOutcome } from "./mailIngest/imapSync.ts";
export { mailState, deriveMailCardState } from "./mailIngest/state.ts";
export type { MailCardState, MailStateView, MailboxStateView } from "./mailIngest/state.ts";
export { requestMailStop, mailErrorKind } from "./mailIngest/liveState.ts";
