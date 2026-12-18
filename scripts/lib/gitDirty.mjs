/**
 * v2.66.3 「改过的文件」 for upgrades and rollbacks.
 *
 * The launcher runs `npm install` when dependencies change. A newer npm on the
 * user's computer rewrites package-lock.json with only metadata (for example
 * `"peer": true`), which then showed up as an edited file and stopped every
 * later upgrade. That file is always npm's output, never the user's work, so it
 * is ignored here and put back before switching versions.
 */

/** npm writes this one; restoring it loses nothing. */
export const REGENERATED_FILES = ["package-lock.json"];

/** Path of one `git status --porcelain` line (rename: the new path). */
function porcelainPath(line) {
  const rest = line.slice(3).trim();
  const arrow = rest.lastIndexOf(" -> ");
  return (arrow >= 0 ? rest.slice(arrow + 4) : rest).replace(/^"|"$/g, "");
}

/** Lines of `git status --porcelain` that are real edits (npm's lockfile left out). */
export function realEdits(porcelain) {
  return String(porcelain || "")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .filter((line) => !REGENERATED_FILES.includes(porcelainPath(line)));
}

/** npm-regenerated files that are currently modified (to restore with git checkout). */
export function regeneratedEdits(porcelain) {
  return String(porcelain || "")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map(porcelainPath)
    .filter((path) => REGENERATED_FILES.includes(path));
}
