import { markFreshPage } from "./freshPage.ts";

/** v2.20.0: open 设置 with one section already unfolded (e.g. 录入与运维 →「检查设置」). */
let pending: string | null = null;

export function presetSettingsSection(id: string) {
  pending = id;
  markFreshPage("settings");
}

export function takeSettingsSection(): string | null {
  const id = pending;
  pending = null;
  return id;
}
