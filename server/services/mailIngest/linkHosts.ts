/** mailIngest · linkHosts: 去标签后链接就没了，先把域名记下来（只记域名，不记完整链接）。 */
export function linkHostsOf(html: unknown): string {
  if (typeof html !== "string") return "";
  const hosts: string[] = [];
  for (const m of html.matchAll(/href\s*=\s*["']?https?:\/\/([a-z0-9.-]+)/gi)) {
    hosts.push(m[1]!.toLowerCase());
    if (hosts.length >= 200) break;
  }
  // 保留重复次数：四站识别按出现次数取多数
  return hosts.join(" ").slice(0, 4000);
}
