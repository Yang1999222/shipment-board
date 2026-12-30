/** 现在登录的是谁、什么角色（v3.15.1）。打开时问过会话的，main.tsx 直接放进来，不再问一次。 */
import { useQuery } from "@tanstack/react-query";
import { fetchMe, type Me } from "./membersApi.ts";

export const ME_KEY = ["me"] as const;

/** null = 还没问到：先按管理员的样子显示，能不能看由服务端拦 */
export function useMe(apiOnline: boolean): Me | null {
  const q = useQuery({
    queryKey: ME_KEY,
    queryFn: async () => {
      const me = await fetchMe();
      // 当成没读到，连上以后会再问；存成 null 就不会再问了
      if (!me) throw new Error("没问到登录的是谁");
      return me;
    },
    enabled: apiOnline,
    staleTime: Infinity,
  });
  return q.data ?? null;
}
