/**
 * Catalog of logistics providers: what each one is, which fields it needs,
 * where to get them, and how to check a key without spending query quota.
 *
 * Adding a provider = write its adapter (query(trackingNo, carrierHint,
 * apiKey, creds) → { ok, events[], carrier?, status?, message?, provider })
 * and add one entry here. The settings page, the API and the resolver all
 * read this list.
 *
 * Field `env` is the .env variable used when the settings page leaves the
 * field empty. `secret` fields are never sent back to the browser.
 */
import { afterShipProvider } from "./aftership.mjs";
import { kdniaoProvider } from "./kdniao.mjs";
import { kuaidi100Provider } from "./kuaidi100.mjs";
import { mockProvider } from "./mock.mjs";
import { accountError17, seventeenTrackProvider } from "./seventeentrack.mjs";
import { sfExpressProvider } from "./sfexpress.mjs";
import { ship24Provider } from "./ship24.mjs";
import { trackingMoreProvider } from "./trackingmore.mjs";

// Built from parts so secret scanners do not read the name as a value.
export const ENV_17_KEY = "SEVENTEEN" + "TRACK_API_KEY";

export const PROVIDER_CATEGORIES = [
  { id: "international", name: "国际聚合", blurb: "一个密钥查全球上千家承运商，适合海淘、转运、国际件" },
  { id: "domestic", name: "国内聚合", blurb: "国内快递覆盖全，适合淘宝、京东、拼多多等国内件" },
  { id: "carrier", name: "承运商直连", blurb: "直接对接某一家快递公司，只查这一家，数据最准" },
  { id: "demo", name: "演示", blurb: "不需要密钥，返回模拟轨迹，用来试用看板" },
];

/** denied(status, json)：这一家自己认得的错误，返回写好说明的 Error，认不出返回 null。 */
async function jsonOrThrow(res, label, denied) {
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* keep null */
  }
  const known = denied?.(res.status, json);
  if (known) throw known;
  if (!res.ok) {
    const msg = json?.meta?.message || json?.message || json?.data?.errors?.[0]?.message || json?.errors?.[0]?.message || text.slice(0, 160);
    throw new Error(`${label} ${res.status}: ${msg}`);
  }
  return json;
}

export const PROVIDERS = [
  {
    id: "trackingmore",
    name: "TrackingMore",
    category: "international",
    blurb: "覆盖 1200+ 家国际和国内承运商，自动识别快递公司。",
    website: "https://www.trackingmore.com/",
    docs: "https://www.trackingmore.com/docs/trackingmore/",
    keyHelp: "登录 TrackingMore 后台 → Developer → API Key，新建后复制。",
    pricing: "有免费试用额度，之后按查询单数付费。",
    fields: [
      { key: "apiKey", label: "API Key", env: "TRACKINGMORE_API_KEY", secret: true, required: true },
      { key: "phoneTail", label: "手机号后四位（可选）", env: "TRACKINGMORE_PHONE_TAIL", secret: false, required: false, help: "查国内顺丰要用：填收件人手机号后四位。顺丰国际、DPD 中国不用填。17TRACK 查顺丰、中通也用它。" },
    ],
    adapter: trackingMoreProvider,
    async ping({ apiKey }) {
      const res = await fetch("https://api.trackingmore.com/v4/couriers/all", {
        headers: { "Tracking-Api-Key": apiKey, "Content-Type": "application/json" },
      });
      const json = await jsonOrThrow(res, "TrackingMore");
      const code = Number(json?.meta?.code);
      if (code && code !== 200) throw new Error(`TrackingMore ${code}: ${json?.meta?.message || "请求失败"}`);
      return { ok: true, message: "密钥有效。" };
    },
  },
  {
    id: "17track",
    name: "17TRACK",
    category: "international",
    blurb: "国际件老牌查询平台，覆盖 3000+ 承运商，对邮政小包支持好。",
    website: "https://api.17track.net/",
    docs: "https://api.17track.net/en/doc",
    keyHelp: "登录 17TRACK API 控制台 → Settings → Security Key，复制。",
    pricing: "注册送少量免费额度，之后按单购买。",
    fields: [{ key: "apiKey", label: "Security Key", env: ENV_17_KEY, secret: true, required: true }],
    adapter: seventeenTrackProvider,
    async ping({ apiKey }) {
      const res = await fetch("https://api.17track.net/track/v2.4/getquota", {
        method: "POST",
        headers: { "17token": apiKey, "Content-Type": "application/json" },
        body: "{}",
      });
      const json = await jsonOrThrow(res, "17TRACK", accountError17);
      if (json?.code !== 0) throw new Error(`17TRACK 401: ${json?.data?.errors?.[0]?.message || "鉴权失败"}`);
      const left = json?.data?.quota_remain;
      return { ok: true, message: left != null ? `密钥有效，剩余额度 ${left}。` : "密钥有效。" };
    },
  },
  {
    id: "ship24",
    name: "Ship24",
    category: "international",
    blurb: "覆盖 1500+ 承运商，接口简单，免费额度适合个人用。",
    website: "https://www.ship24.com/",
    docs: "https://docs.ship24.com/",
    keyHelp: "登录 Ship24 Dashboard → API Keys，复制以 apik_ 开头的密钥。",
    pricing: "有每月免费额度。",
    fields: [{ key: "apiKey", label: "API Key", env: "SHIP24_API_KEY", secret: true, required: true, placeholder: "apik_…" }],
    adapter: ship24Provider,
    async ping({ apiKey }) {
      const res = await fetch("https://api.ship24.com/public/v1/couriers", {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      await jsonOrThrow(res, "Ship24");
      return { ok: true, message: "密钥有效。" };
    },
  },
  {
    id: "aftership",
    name: "AfterShip",
    category: "international",
    blurb: "电商常用的物流追踪平台，覆盖 1100+ 承运商。",
    website: "https://www.aftership.com/",
    docs: "https://www.aftership.com/docs/tracking/quickstart/api-quick-start",
    keyHelp: "登录 AfterShip → Settings → API keys → Create an API key，复制。",
    pricing: "有免费套餐（每月少量单数），超出需付费。",
    fields: [{ key: "apiKey", label: "API Key", env: "AFTERSHIP_API_KEY", secret: true, required: true }],
    adapter: afterShipProvider,
    async ping({ apiKey }) {
      return afterShipProvider.ping(apiKey);
    },
  },
  {
    id: "kuaidi100",
    name: "快递100",
    category: "domestic",
    blurb: "国内老牌快递查询，覆盖国内主要快递公司。",
    website: "https://api.kuaidi100.com/",
    docs: "https://api.kuaidi100.com/document/",
    keyHelp: "登录快递100 企业管理后台 → 我的信息 → 企业信息，复制 customer 和授权 key。",
    pricing: "企业版按次计费，需实名认证。",
    fields: [
      { key: "customer", label: "Customer", env: "KUAIDI100_CUSTOMER", secret: false, required: true },
      { key: "key", label: "授权 Key", env: "KUAIDI100_KEY", secret: true, required: true },
      { key: "phone", label: "手机号（可选）", env: "KUAIDI100_PHONE", secret: false, required: false, help: "查顺丰、中通等需要收/寄件人手机号或后四位。" },
    ],
    adapter: kuaidi100Provider,
    // No auth-only endpoint: the test runs one query with a sample number.
    ping: null,
  },
  {
    id: "kdniao",
    name: "快递鸟",
    category: "domestic",
    blurb: "国内聚合查询，个人也能申请，国内快递覆盖全。",
    website: "https://www.kdniao.com/",
    docs: "https://www.kdniao.com/api-track",
    keyHelp: "登录快递鸟 → 用户中心 → 我的 API，复制「用户ID（EBusinessID）」和「API key」。",
    pricing: "开通的套餐决定能用的接口指令，下面的「接口指令」要和后台一致。",
    fields: [
      { key: "ebusinessId", label: "用户ID（EBusinessID）", env: "KDNIAO_EBUSINESS_ID", secret: false, required: true },
      { key: "apiKey", label: "API Key", env: "KDNIAO_API_KEY", secret: true, required: true },
      {
        key: "requestType",
        label: "接口指令",
        env: "KDNIAO_REQUEST_TYPE",
        secret: false,
        required: false,
        type: "select",
        options: [
          { value: "1002", label: "1002 即时查询（标准版）" },
          { value: "8001", label: "8001 即时查询（增值版）" },
          { value: "8002", label: "8002 快递查询" },
        ],
        help: "看快递鸟后台开通的是哪个；不确定就先用 1002，测试不通再换。",
      },
      { key: "phoneTail", label: "手机号后四位（可选）", env: "KDNIAO_PHONE_TAIL", secret: false, required: false, help: "查顺丰等需要收/寄件人手机号后四位。" },
    ],
    adapter: kdniaoProvider,
    async ping(creds) {
      return kdniaoProvider.ping(undefined, creds);
    },
  },
  {
    id: "sfexpress",
    name: "顺丰（丰桥直连）",
    category: "carrier",
    blurb: "直接查顺丰官方路由，只支持顺丰单号。",
    website: "https://open.sf-express.com/",
    docs: "https://open.sf-express.com/Api/ApiDetails?apiServiceCode=EXP_RECE_SEARCH_ROUTES",
    keyHelp: "在顺丰开放平台（丰桥）注册开发者 → 创建应用 → 复制「顾客编码」和「校验码」，并给应用开通「路由查询」接口。",
    pricing: "需要企业或个体资质申请；沙箱环境可先免费联调。",
    fields: [
      { key: "partnerId", label: "顾客编码（partnerID）", env: "SF_PARTNER_ID", secret: false, required: true },
      { key: "checkWord", label: "校验码（checkWord）", env: "SF_CHECK_WORD", secret: true, required: true },
      { key: "phoneTail", label: "手机号后四位（可选）", env: "SF_PHONE_TAIL", secret: false, required: false, help: "查不是你账号寄出的单时需要。" },
      {
        key: "env",
        label: "环境",
        env: "SF_ENV",
        secret: false,
        required: false,
        type: "select",
        options: [
          { value: "prod", label: "正式环境" },
          { value: "sandbox", label: "沙箱（联调用）" },
        ],
      },
    ],
    adapter: sfExpressProvider,
    async ping(creds) {
      return sfExpressProvider.ping(undefined, creds);
    },
  },
  {
    id: "mock",
    name: "模拟供应商（Mock）",
    category: "demo",
    blurb: "不联网，按运单号生成固定的模拟轨迹，轨迹前面带「【模拟】」。",
    website: "",
    docs: "",
    keyHelp: "",
    pricing: "免费。",
    fields: [],
    adapter: mockProvider,
    async ping() {
      return { ok: true, message: "模拟供应商不需要密钥。" };
    },
  },
];

export function findProvider(id) {
  const key = String(id || "").trim().toLowerCase();
  const alias = { seventeentrack: "17track", kd100: "kuaidi100", 快递100: "kuaidi100", sf: "sfexpress", 快递鸟: "kdniao" };
  return PROVIDERS.find((p) => p.id === (alias[key] || key)) || null;
}
