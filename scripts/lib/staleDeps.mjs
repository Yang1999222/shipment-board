/**
 * v2.66.5 The launcher reinstalls dependencies when one is missing; a package
 * that is present but at another version than package-lock.json (for example
 * a security update arriving with 升级看板) was not noticed and stayed old.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Direct dependencies whose installed version differs from package-lock.json. */
export function staleDependencies(root, names) {
  let lock;
  try {
    lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages || {};
  } catch {
    return [];
  }
  return names.filter((n) => {
    const want = lock[`node_modules/${n}`]?.version;
    if (!want) return false;
    try {
      return JSON.parse(readFileSync(join(root, "node_modules", n, "package.json"), "utf8")).version !== want;
    } catch {
      return true;
    }
  });
}
