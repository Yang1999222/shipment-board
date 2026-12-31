/**
 * Normalize logistics provider failures into stable error classes.
 * Classes: auth | quota | not_found | invalid | network | upstream | empty | carrier_mismatch | needs_info | unknown
 */

export const PROVIDER_ERROR_LABELS = {
  auth: "凭证无效或未授权",
  quota: "供应商额度/限流",
  not_found: "供应商暂无此单",
  invalid: "运单号无效",
  network: "网络或超时",
  upstream: "供应商接口异常",
  empty: "已连通但暂无轨迹",
  // v2.61.1 查件服务里这个单号登记成了别的承运商
  carrier_mismatch: "承运商对不上",
  // v3.18.1 这家要邮编、手机号后四位才给查
  needs_info: "还差一项资料",
  unknown: "未知错误",
};

/**
 * @param {{
 *   status?: number | null,
 *   code?: number | string | null,
 *   message?: string | null,
 *   provider?: string | null,
 *   ok?: boolean,
 *   eventCount?: number,
 * }} input
 */
export function classifyProviderError(input = {}) {
  const status = Number(input.status);
  const code = input.code;
  const message = String(input.message || "");
  const lower = message.toLowerCase();
  const eventCount = Number(input.eventCount || 0);

  if (input.ok && eventCount === 0) return "empty";
  if (input.ok) return null;

  if (!message && !Number.isFinite(status) && code == null) return "unknown";

  if (
    status === 401 ||
    status === 403 ||
    code === 401 ||
    /unauthorized|forbidden|invalid.?token|invalid.?key|(?:token|key) is invalid|缺少.*api.?key|未配置.*key|凭证|鉴权|auth/i.test(
      message,
    )
  ) {
    return "auth";
  }

  if (
    status === 429 ||
    code === 429 ||
    /quota|rate.?limit|too many|限流|额度|次数用尽|exceed/i.test(message)
  ) {
    return "quota";
  }

  if (
    /econnreset|etimedout|enotfound|fetch failed|network|timeout|aborted|socket/i.test(
      lower,
    )
  ) {
    return "network";
  }

  if (
    /invalid.?tracking|tracking.?number.?invalid|运单号无效|缺少运单号|格式错误/i.test(
      message,
    )
  ) {
    return "invalid";
  }

  if (
    status === 404 ||
    code === 404 ||
    code === 4102 ||
    /not.?found|no exists|暂无此单|无此单|找不到|does not exist|no tracking/i.test(
      message,
    )
  ) {
    return "not_found";
  }

  if (
    (Number.isFinite(status) && status >= 500) ||
    /模拟供应商：查询失败|upstream|internal.?server|bad gateway|5\d\d/.test(
      lower,
    )
  ) {
    return "upstream";
  }

  if (/接口已连通|暂无轨迹|稍后|已建单/.test(message) && eventCount === 0) {
    return "empty";
  }

  return "unknown";
}

export function providerErrorLabel(errorClass) {
  if (!errorClass) return "";
  return PROVIDER_ERROR_LABELS[errorClass] || PROVIDER_ERROR_LABELS.unknown;
}

/** 「分类：原因」；原因里已经写着分类的不再写一遍。 */
export function labelledMessage(errorClass, message) {
  const label = providerErrorLabel(errorClass);
  const text = String(message || "");
  if (!label || !text) return label || text;
  return text.includes(label) ? text : `${label}：${text}`;
}

/** Attach errorClass (+ keep original message) onto a provider result. */
export function withProviderErrorClass(result, extras = {}) {
  const eventCount = Array.isArray(result?.events) ? result.events.length : 0;
  // 服务商自己已经给了明确分类（比如承运商对不上）就不再按文字猜
  const own = result?.errorClass && PROVIDER_ERROR_LABELS[result.errorClass] ? result.errorClass : null;
  const errorClass = own || classifyProviderError({
    ok: Boolean(result?.ok),
    message: result?.message,
    eventCount,
    status: extras.status,
    code: extras.code,
    provider: result?.provider || extras.provider,
  });
  if (!errorClass) return { ...result };
  return {
    ...result,
    errorClass,
    message: labelledMessage(errorClass, result?.message),
  };
}
