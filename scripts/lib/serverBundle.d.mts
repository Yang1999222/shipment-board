export function bundleFiles(root: string, dir?: string): { js: string; info: string };
export function serverBundleReady(root: string, dir?: string): boolean;
export function buildServerBundle(root: string, dir?: string): Promise<{ files: number; bytes: number; ms: number }>;
