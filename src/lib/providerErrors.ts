/** UI labels for logistics provider error classes (keep in sync with scripts/providers/errors.mjs). */

export const PROVIDER_ERROR_LABELS: Record<string, string> = {
  auth: "凭证无效或未授权",
  quota: "供应商额度/限流",
  not_found: "供应商暂无此单",
  invalid: "运单号无效",
  network: "网络或超时",
  upstream: "供应商接口异常",
  empty: "已连通但暂无轨迹",
  unknown: "未知错误",
};

export function providerErrorLabel(errorClass?: string | null): string {
  if (!errorClass) return "";
  return PROVIDER_ERROR_LABELS[errorClass] || PROVIDER_ERROR_LABELS.unknown!;
}

export function formatProviderFailure(input: {
  message?: string | null;
  errorClass?: string | null;
  provider?: string | null;
}): string {
  const label = providerErrorLabel(input.errorClass);
  const base = String(input.message || "").trim();
  const withProvider = input.provider
    ? base.includes(String(input.provider))
      ? base
      : `${base}${base ? " · " : ""}供应商 ${input.provider}`
    : base;
  if (!label) return withProvider || "查询失败";
  if (withProvider.includes(label)) return withProvider;
  return withProvider ? `${label}：${withProvider}` : label;
}
