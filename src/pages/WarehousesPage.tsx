import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CopyButton } from "../components/CopyButton.tsx";
import { BoxList } from "../components/BoxList.tsx";
import { ConsolidationPreviewPanel } from "../components/ConsolidationPreviewPanel.tsx";
import { WarehousePackageList } from "../components/WarehousePackageList.tsx";
import {
  FORWARDER_TABS,
  FORWARDING_KEY,
  forwardingFor,
  fetchForwarding,
  presetForwardingView,
} from "../lib/forwardingApi.ts";
import {
  NOTE_PLACEHOLDERS,
  WAREHOUSES_KEY,
  WAREHOUSE_COUNTRIES,
  WAREHOUSE_CURRENCIES,
  bucketsByWarehouse,
  cnyText,
  cnyTotal,
  currencySymbol,
  createWarehouse,
  fetchWarehouses,
  filterWarehouses,
  forwarderLabel,
  overdueText,
  stageForWarehouseView,
  takeWarehouseNew,
  takeWarehouseSelected,
  packagesByWarehouse,
  renderInboundNote,
  storageText,
  updateWarehouse,
  type Warehouse,
  type WarehouseFilter,
  type WarehouseBuckets,
  type WarehouseInput,
} from "../lib/warehousesApi.ts";
import type { Shipment } from "../types.ts";
import { RATE_FIELDS, rateText, readRate } from "../domain/shippingRate.ts";

type Mode = { kind: "list" } | { kind: "new" } | { kind: "edit"; id: string } | { kind: "box"; warehouseId: string; ids: string[] };

/** 看包裹再回来时还原筛选和选中的仓库（刷新浏览器就回到默认）。 */
let lastFilter: WarehouseFilter = { kind: "all", status: "active", search: "" };
let lastSelected: string | null = null;

/**
 * 转运仓库（v2.18.0，Stitch「转运仓库」「新建 / 编辑自定义仓库」）：服务商仓和自己加的仓库。
 * 右侧是选中仓库的收件信息、入仓备注（一键复制）和还在仓里的包裹。
 */
export function WarehousesPage({
  shipments,
  apiOnline,
  onOpenShipment,
  onOpenForwarding,
  onChanged,
  notify,
}: {
  shipments: Shipment[];
  apiOnline: boolean;
  /** v3 合箱后重读订单 */
  onChanged: () => Promise<unknown> | void;
  notify?: (text: string, tone?: "ok" | "error") => void;
  onOpenShipment: (pageId: string) => void;
  /** 「查看全部」→ 我的转运（带上仓库编码搜索） */
  onOpenForwarding: () => void;
}) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: WAREHOUSES_KEY, queryFn: fetchWarehouses, enabled: apiOnline, staleTime: 30_000 });
  const fwd = useQuery({ queryKey: FORWARDING_KEY, queryFn: fetchForwarding, enabled: apiOnline, staleTime: 30_000 });
  const [mode, setMode] = useState<Mode>(() => (takeWarehouseNew() ? { kind: "new" } : { kind: "list" }));
  const [filter, setFilter] = useState<WarehouseFilter>(lastFilter);
  // v2.43.0 从我的转运「← 返回转运仓库」回来：选中原来的仓库
  const [selected, setSelected] = useState<string | null>(() => takeWarehouseSelected() ?? lastSelected);
  const [msg, setMsg] = useState("");
  /** 有底部提示条就用它：仓库一多，写在页首的看不到 */
  const say = (text: string, tone: "ok" | "error" = "ok") => (notify ? notify(text, tone) : setMsg(text));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    lastFilter = filter;
    lastSelected = selected;
  }, [filter, selected]);

  // 回到这页时把选中的仓库滚到眼前
  const scrolledRef = useRef(false);
  useEffect(() => {
    if (scrolledRef.current || !selected || !list.data) return;
    scrolledRef.current = true;
    document.querySelector(`.wh-row[data-id="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected, list.data]);

  const all = useMemo(() => list.data || [], [list.data]);
  const byWh = useMemo(() => packagesByWarehouse(shipments, fwd.data, all), [shipments, fwd.data, all]);
  // v2.65.0 已入仓 / 待入仓 / 已出库，仓库表两个数和右侧明细用
  const buckets = useMemo(() => bucketsByWarehouse(shipments, fwd.data, all), [shipments, fwd.data, all]);
  const rows = useMemo(() => filterWarehouses(all, filter), [all, filter]);
  const current = all.find((w) => w.id === selected) || null;

  const stats = useMemo(() => {
    let inWh = 0;
    for (const v of byWh.values()) inWh += v.length;
    return {
      total: all.length,
      custom: all.filter((w) => !w.forwarder).length,
      inWh,
      disabled: all.filter((w) => !w.active).length,
    };
  }, [all, byWh]);

  async function refresh() {
    await qc.invalidateQueries({ queryKey: WAREHOUSES_KEY });
  }

  async function toggleActive(w: Warehouse) {
    if (busy) return false;
    setBusy(true);
    const r = await updateWarehouse(w.id, { active: !w.active });
    setBusy(false);
    say(r.ok ? `${w.name} 已${w.active ? "停用" : "启用"}` : r.message, r.ok ? "ok" : "error");
    if (r.ok) await refresh();
    return r.ok;
  }

  if (mode.kind === "box") {
    const rowsInBox = (buckets.get(mode.warehouseId)?.inbound || [])
      .filter((p) => mode.ids.includes(p.s.id))
      .map((p) => ({ s: p.s, f: forwardingFor(p.s, fwd.data) }));
    return (
      <section className="fwd-page" aria-label="转运仓库 · 合箱">
        <header className="fwd-head">
          <div>
            <h1>转运仓库 · 合箱</h1>
            <p>核对勾选的包裹，填上转运商给的下一段单号</p>
          </div>
        </header>
        <ConsolidationPreviewPanel
          rows={rowsInBox}
          warehouses={all}
          apiOnline={apiOnline}
          onBack={() => setMode({ kind: "list" })}
          onRemove={(id) => setMode({ ...mode, ids: mode.ids.filter((x) => x !== id) })}
          onOpenWarehouse={(id) => setMode({ kind: "edit", id })}
          onBoxed={async () => {
            await onChanged();
            setMode({ kind: "list" });
          }}
          notify={notify}
        />
      </section>
    );
  }

  if (mode.kind !== "list") {
    const editing = mode.kind === "edit" ? all.find((w) => w.id === mode.id) || null : null;
    return (
      <WarehouseForm
        key={mode.kind === "edit" ? mode.id : "new"}
        initial={editing}
        busy={busy}
        onCancel={() => setMode({ kind: "list" })}
        onToggleActive={editing ? () => void toggleActive(editing).then((ok) => ok && setMode({ kind: "list" })) : undefined}
        onSaved={async (w, created) => {
          await refresh();
          setSelected(w.id);
          // 新建的仓库默认启用；停用的看不到，切到对应的状态。
          setFilter((f) => ({ ...f, status: w.active ? "active" : "disabled" }));
          say(created ? `已新建 ${w.name}（${w.code}）` : `已保存 ${w.name}`);
          setMode({ kind: "list" });
        }}
      />
    );
  }

  const set = (patch: Partial<WarehouseFilter>) => setFilter((f) => ({ ...f, ...patch }));

  return (
    <section className="wh-page" aria-label="转运仓库">
      <header className="fwd-head">
        <div>
          <h1>转运仓库</h1>
          <p>管理服务商仓和自定义转运仓，供我的转运入仓与备注使用</p>
        </div>
        <div className="fwd-head-actions">
          <button type="button" className="btn-primary" disabled={!apiOnline} onClick={() => setMode({ kind: "new" })}>
            ＋ 新建自定义仓库
          </button>
        </div>
      </header>
      {msg ? <p className="form-msg" role="status">{msg}</p> : null}
      {!apiOnline ? <p className="form-msg form-msg-error">服务端未连接：转运仓库存在服务端里。</p> : null}
      {list.error ? <p className="form-msg form-msg-error">{(list.error as Error).message}</p> : null}

      <div className="wh-stats">
        <Stat label="仓库总数" value={stats.total} tone="accent" icon="warehouse" />
        <Stat label="自定义仓库" value={stats.custom} tone="info" icon="pin" />
        <Stat label="在仓包裹" value={stats.inWh} tone="warning" icon="box" />
        <Stat label="已停用" value={stats.disabled} tone="neutral" icon="off" />
      </div>

      <div className="wh-filters">
        <div className="wh-segs">
          <div className="wh-seg" role="group" aria-label="仓库类型">
            {(
              [
                ["all", "全部"],
                ["custom", "自定义"],
                ["provider", "服务商仓"],
              ] as const
            ).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={filter.kind === id} onClick={() => set({ kind: id })}>
                {label}
              </button>
            ))}
          </div>
          <span className="wh-seg-gap" aria-hidden="true" />
          <div className="wh-seg" role="group" aria-label="启用状态">
            {(
              [
                ["active", "启用"],
                ["disabled", "停用"],
              ] as const
            ).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={filter.status === id} onClick={() => set({ status: id })}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <input
          type="search"
          className="fwd-search wh-search"
          value={filter.search}
          onChange={(e) => set({ search: e.target.value })}
          placeholder="搜索仓库名称、编码、城市"
          aria-label="搜索仓库名称、编码、城市"
        />
      </div>

      <div className={current ? "wh-split" : "wh-split wh-split-one"}>
        <div className="fwd-table-wrap">
          <table className="fwd-table wh-table">
            <thead>
              <tr>
                <th>仓库名称</th>
                <th>仓库编码</th>
                <th>类型</th>
                <th>关联服务商</th>
                <th>国家或地区</th>
                <th>免费存放</th>
                <th>在仓 / 待入仓</th>
                <th>状态</th>
                <th className="fwd-act">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((w) => (
                <tr
                  key={w.id}
                  className="wh-row"
                  data-id={w.id}
                  aria-selected={w.id === selected}
                  data-disabled={!w.active || undefined}
                  onClick={() => setSelected(w.id)}
                >
                  <td className="wh-name">{w.name}</td>
                  <td data-label="编码">
                    <code>{w.code}</code>
                  </td>
                  <td data-label="类型">
                    <span className="wh-kind" data-custom={!w.forwarder || undefined}>
                      {w.forwarder ? "服务商仓" : "自定义"}
                    </span>
                  </td>
                  <td data-label="服务商" className={w.forwarder ? undefined : "wh-dim"}>{forwarderLabel(w.forwarder)}</td>
                  <td data-label="地区">{placeText(w)}</td>
                  <td data-label="免费存放">{storageText(w)}</td>
                  <td data-label="在仓 / 待入仓" className="wh-num">
                    <WarehouseCounts b={buckets.get(w.id)} />
                  </td>
                  <td data-label="状态">
                    <StatusPill active={w.active} />
                  </td>
                  <td className="fwd-act">
                    <button
                      type="button"
                      className="fwd-link"
                      aria-label={`查看 ${w.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelected(w.id);
                      }}
                    >
                      ›
                    </button>
                  </td>
                </tr>
              ))}
              {!rows.length ? (
                <tr>
                  <td colSpan={9} className="fwd-empty">
                    {list.isLoading
                      ? "读取中…"
                      : all.length
                        ? "没有符合筛选的仓库。"
                        : "还没有仓库。点右上角「新建自定义仓库」，把常用的转运仓地址存起来。"}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        {current ? (
          <WarehousePanel
            w={current}
            buckets={buckets.get(current.id) || EMPTY_BUCKETS}
            busy={busy}
            onClose={() => setSelected(null)}
            onEdit={() => setMode({ kind: "edit", id: current.id })}
            onToggleActive={() => void toggleActive(current)}
            onOpenShipment={onOpenShipment}
            onBox={apiOnline ? (ids) => setMode({ kind: "box", warehouseId: current.id, ids }) : undefined}
            boxes={<BoxList apiOnline={apiOnline} shipments={shipments} warehouses={all} warehouse={current} onChanged={onChanged} notify={notify} />}
            onViewAll={() => {
              const pkgs = byWh.get(current.id) || [];
              const tab = FORWARDER_TABS.find((t) => t.id === current.forwarder)?.id ?? "all";
              presetForwardingView({
                tab,
                warehouseId: current.id,
                // v2.65.0 有已出库的就看全部在途，票数和明细里的「关联共 N 票」一致
                stage: buckets.get(current.id)?.departed.length ? "active" : stageForWarehouseView(pkgs),
                fromWarehouse: { id: current.id, name: current.name },
              });
              onOpenForwarding();
            }}
          />
        ) : null}
      </div>
    </section>
  );
}

const EMPTY_BUCKETS: WarehouseBuckets = { inbound: [], awaiting: [], departed: [] };

/** 仓库表一格：「2 · 1」（在仓 · 待入仓），下面一行在仓货值。 */
function WarehouseCounts({ b }: { b: WarehouseBuckets | undefined }) {
  const inbound = b?.inbound.length || 0;
  const awaiting = b?.awaiting.length || 0;
  const sum = b ? cnyTotal(b.inbound) : null;
  return (
    <span className="wh-counts" title={`在仓 ${inbound} 件 · 待入仓 ${awaiting} 件`}>
      <span>
        <strong>{inbound}</strong>
        <span className="wh-dim"> · {awaiting}</span>
      </span>
      {sum ? <small className="wh-dim">在仓货值 约 {cnyText(sum.total)}</small> : null}
    </span>
  );
}

function placeText(w: Pick<Warehouse, "country" | "city">): string {
  return w.city && !w.country.includes(w.city) ? `${w.country} ${w.city}` : w.country;
}

const STAT_ICONS: Record<string, string[]> = {
  warehouse: ["M2.8 8 10 3.5 17.2 8v8.5H2.8z", "M6 16.5v-6h8v6M6 13h8"],
  pin: ["M10 17s5-4.6 5-8.5a5 5 0 0 0-10 0C5 12.4 10 17 10 17z", "M10 10.3a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z"],
  box: ["M10 2.8 16.5 6.4v7.2L10 17.2 3.5 13.6V6.4z", "M3.5 6.4 10 10l6.5-3.6M10 10v7.2"],
  off: ["M10 16.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z", "M5.4 5.4l9.2 9.2"],
};

function Stat({ label, value, tone, icon }: { label: string; value: number; tone: string; icon: keyof typeof STAT_ICONS }) {
  return (
    <div className="wh-stat">
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
      <span className="wh-stat-icon" data-tone={tone} aria-hidden="true">
        <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          {STAT_ICONS[icon]!.map((d) => (
            <path key={d} d={d} />
          ))}
        </svg>
      </span>
    </div>
  );
}

function StatusPill({ active }: { active: boolean }) {
  return (
    <span className="wh-status" data-active={active || undefined}>
      <span aria-hidden="true" />
      {active ? "启用" : "停用"}
    </span>
  );
}

function WarehousePanel({
  w,
  buckets,
  busy,
  onClose,
  onEdit,
  onToggleActive,
  onOpenShipment,
  onViewAll,
  onBox,
  boxes,
}: {
  onBox?: (shipmentIds: string[]) => void;
  /** 从这个仓发出的箱子 */
  boxes: ReactNode;
  w: Warehouse;
  buckets: WarehouseBuckets;
  busy: boolean;
  onClose: () => void;
  onEdit: () => void;
  onToggleActive: () => void;
  onOpenShipment: (pageId: string) => void;
  onViewAll: () => void;
}) {
  const note = renderInboundNote(w);
  return (
    <aside className="wh-panel" aria-label={`${w.name} 详情`}>
      <header className="wh-panel-head">
        <div>
          <div className="wh-panel-title">
            <h2>{w.name}</h2>
            <StatusPill active={w.active} />
          </div>
          <code className="wh-panel-sub">
            {w.code} · {w.forwarder ? `${forwarderLabel(w.forwarder)} 服务商仓` : "自定义仓库"}
          </code>
        </div>
        <button type="button" className="wh-x" aria-label="关闭详情" onClick={onClose}>
          ×
        </button>
      </header>

      <dl className="wh-fields">
        <dt>国家或地区</dt>
        <dd>{placeText(w)}</dd>
        <dt>详细地址</dt>
        <dd className="wh-strong">
          {w.address} <CopyButton text={w.address} />
        </dd>
        <dt>收件人</dt>
        <dd className="wh-strong">{w.recipient}</dd>
        <dt>联系电话</dt>
        <dd>
          <code>{w.phone}</code> <CopyButton text={w.phone} />
        </dd>
        <dt>免费存放</dt>
        <dd>{w.freeDays}天</dd>
        <dt>超期收费</dt>
        <dd>{overdueText(w)}</dd>
        <dt>合箱计费</dt>
        <dd>{w.rate ? rateText(w.rate, currencySymbol) : "没设（编辑仓库时可以填首重 / 续重价格，合箱时会按它试算运费）"}</dd>
      </dl>

      <div className="wh-note">
        <div className="wh-note-head">
          <span>入仓备注模板</span>
          <CopyButton text={note} label="一键复制" />
        </div>
        <p className="wh-note-body">{note}</p>
      </div>

      <WarehousePackageList key={w.id} w={w} buckets={buckets} onOpenShipment={onOpenShipment} onViewAll={onViewAll} onBox={onBox} />
      {boxes}

      <footer className="wh-panel-foot">
        <button type="button" className="btn-secondary" onClick={onEdit}>
          ✎ 编辑仓库
        </button>
        <button
          type="button"
          className={w.active ? "btn-ghost danger" : "btn-ghost"}
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={onToggleActive}
        >
          {w.active ? "⊘ 停用" : "启用"}
        </button>
      </footer>
    </aside>
  );
}

type FormState = {
  code: string;
  name: string;
  forwarder: string;
  country: string;
  city: string;
  address: string;
  recipient: string;
  phone: string;
  freeDays: string;
  overdueFee: string;
  overdueCurrency: string;
  noteTemplate: string;
  active: boolean;
  /** v2.50.0 合箱计费（选填） */
  rateOn: boolean;
  rateCurrency: string;
  rateFirstKg: string;
  rateFirstFee: string;
  rateStepKg: string;
  rateStepFee: string;
  rateServiceFee: string;
};

/** 服务端 / 校验返回的 rate.firstKg → 表单里的 rateFirstKg */
function rateFormKey(field: string): keyof FormState | null {
  const m = /^rate\.(\w+)$/.exec(field);
  if (!m) return null;
  const k = m[1]!;
  return `rate${k[0]!.toUpperCase()}${k.slice(1)}` as keyof FormState;
}

const REQUIRED: { key: keyof FormState; label: string }[] = [
  { key: "name", label: "仓库名称" },
  { key: "code", label: "仓库编码" },
  { key: "country", label: "国家或地区" },
  { key: "city", label: "城市" },
  { key: "address", label: "详细地址" },
  { key: "recipient", label: "收件人" },
  { key: "phone", label: "联系电话" },
  { key: "freeDays", label: "免费存放天数" },
  { key: "overdueFee", label: "超期费用" },
];

function toForm(w: Warehouse | null): FormState {
  return {
    code: w?.code || "",
    name: w?.name || "",
    forwarder: w?.forwarder || "",
    country: w?.country || WAREHOUSE_COUNTRIES[0]!,
    city: w?.city || "",
    address: w?.address || "",
    recipient: w?.recipient || "",
    phone: w?.phone || "",
    freeDays: w ? String(w.freeDays) : "",
    overdueFee: w ? String(w.overdueFee) : "0",
    overdueCurrency: w?.overdueCurrency || "CNY",
    noteTemplate: w?.noteTemplate || "[转运入仓] 客户：{客户} / 仓码：{仓码} / 请核对运单号 {运单号} 后入仓",
    active: w ? w.active : true,
    rateOn: Boolean(w?.rate),
    rateCurrency: w?.rate?.currency || w?.overdueCurrency || "CNY",
    rateFirstKg: w?.rate ? String(w.rate.firstKg) : "0.5",
    rateFirstFee: w?.rate ? String(w.rate.firstFee) : "",
    rateStepKg: w?.rate ? String(w.rate.stepKg) : "0.5",
    rateStepFee: w?.rate ? String(w.rate.stepFee) : "",
    rateServiceFee: w?.rate ? String(w.rate.serviceFee) : "0",
  };
}

function WarehouseForm({
  initial,
  busy,
  onCancel,
  onSaved,
  onToggleActive,
}: {
  initial: Warehouse | null;
  busy: boolean;
  onCancel: () => void;
  onSaved: (w: Warehouse, created: boolean) => void | Promise<void>;
  onToggleActive?: () => void;
}) {
  const editing = Boolean(initial);
  const [f, setF] = useState<FormState>(() => toForm(initial));
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [formErr, setFormErr] = useState("");
  const [saving, setSaving] = useState(false);
  const firstRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // 只在打开时放一次：从别的页面回来（v3.4.0 页面留在后台）不把光标抢走
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) firstRef.current?.focus();
    focused.current = true;
  }, []);
  // 有错时把光标放到第一个出错的框（页面会滚过去）。
  useEffect(() => {
    if (Object.values(errors).some(Boolean)) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  const set = (key: keyof FormState) => (e: { target: { value: string } }) => {
    setF((p) => ({ ...p, [key]: e.target.value }));
    setErrors((p) => ({ ...p, [key]: undefined }));
  };
  const countries = WAREHOUSE_COUNTRIES.includes(f.country) ? WAREHOUSE_COUNTRIES : [f.country, ...WAREHOUSE_COUNTRIES];
  const preview = renderInboundNote({ noteTemplate: f.noteTemplate, recipient: f.recipient || "{客户}", code: f.code.toUpperCase() || "{仓码}" });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const missing: Partial<Record<keyof FormState, string>> = {};
    for (const r of REQUIRED) if (!String(f[r.key]).trim()) missing[r.key] = `请填写${r.label}`;
    if (Object.keys(missing).length) {
      setErrors(missing);
      setFormErr("还有必填项没填。");
      return;
    }
    let rate = null;
    if (f.rateOn) {
      const r = readRate(
        {
          currency: f.rateCurrency,
          firstKg: f.rateFirstKg,
          firstFee: f.rateFirstFee,
          stepKg: f.rateStepKg,
          stepFee: f.rateStepFee,
          serviceFee: f.rateServiceFee || "0",
        },
        WAREHOUSE_CURRENCIES.map((c) => c.code),
      );
      if ("field" in r) {
        const key = rateFormKey(r.field);
        if (key) setErrors({ [key]: r.message });
        setFormErr(r.message);
        return;
      }
      rate = r.rate;
    }
    const input: WarehouseInput = {
      code: f.code.trim().toUpperCase(),
      name: f.name.trim(),
      forwarder: f.forwarder || null,
      country: f.country.trim(),
      city: f.city.trim(),
      address: f.address.trim(),
      recipient: f.recipient.trim(),
      phone: f.phone.trim(),
      freeDays: Number(f.freeDays),
      overdueFee: Number(f.overdueFee),
      overdueCurrency: f.overdueCurrency,
      noteTemplate: f.noteTemplate.trim() || null,
      rate,
      active: f.active,
    };
    setSaving(true);
    setFormErr("");
    const r = initial ? await updateWarehouse(initial.id, { ...input, code: initial.code }) : await createWarehouse(input);
    setSaving(false);
    if (r.ok) {
      await onSaved(r.warehouse, !initial);
      return;
    }
    if (r.field) setErrors({ [rateFormKey(r.field) || r.field]: r.message });
    setFormErr(r.message);
  }

  const err = (key: keyof FormState) =>
    errors[key] ? (
      <small className="field-hint field-hint-error" role="alert">
        {errors[key]}
      </small>
    ) : null;

  return (
    <section className="wh-form-page" aria-label={editing ? "编辑自定义仓库" : "新建自定义仓库"}>
      <nav className="wh-crumbs" aria-label="位置">
        <button type="button" className="fwd-link" onClick={onCancel}>
          转运仓库
        </button>
        <span aria-hidden="true">›</span>
        <span>{editing ? "编辑自定义仓库" : "新建自定义仓库"}</span>
      </nav>
      <header className="wh-form-title">
        <h1>{editing ? "编辑自定义仓库" : "新建自定义仓库"}</h1>
        <p>{editing ? "修改收件信息、存放规则和入仓备注模板" : "自定义仓库可用于包裹入仓时选择，方便管理您的私人物流渠道"}</p>
      </header>

      <form ref={formRef} className="wh-card" onSubmit={(e) => void submit(e)} noValidate>
        <div className="wh-card-head">
          <h2>仓库基础配置信息</h2>
          <span className="wh-req-note">* 为必填项</span>
        </div>
        <div className="wh-card-body">
          <div className="wh-grid">
            <label className="wh-field">
              <span>
                仓库名称 <em>*</em>
              </span>
              <input ref={firstRef} value={f.name} onChange={set("name")} placeholder="例如：宁波自用中转仓" maxLength={60} aria-invalid={Boolean(errors.name)} />
              {err("name")}
            </label>
            <label className="wh-field">
              <span>
                仓库编码 <em>*</em>
              </span>
              <input
                className="wh-mono"
                value={f.code}
                onChange={set("code")}
                placeholder="例如：WH-NB-C01"
                maxLength={32}
                readOnly={editing}
                aria-invalid={Boolean(errors.code)}
              />
              {editing ? <small className="field-hint">仓库编码生成后不可直接修改</small> : null}
              {err("code")}
            </label>
          </div>
          <div className="wh-grid">
            <label className="wh-field">
              <span>
                国家或地区 <em>*</em>
              </span>
              <select value={f.country} onChange={set("country")}>
                {countries.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              {err("country")}
            </label>
            <label className="wh-field">
              <span>
                城市 <em>*</em>
              </span>
              <input value={f.city} onChange={set("city")} placeholder="例如：宁波市" maxLength={60} aria-invalid={Boolean(errors.city)} />
              {err("city")}
            </label>
          </div>
          <label className="wh-field">
            <span>
              详细地址 <em>*</em>
            </span>
            <textarea value={f.address} onChange={set("address")} rows={2} placeholder="例如：浙江省宁波市鄞州区集运路18号" maxLength={300} aria-invalid={Boolean(errors.address)} />
            {err("address")}
          </label>
          <div className="wh-grid">
            <label className="wh-field">
              <span>
                收件人 <em>*</em>
              </span>
              <input value={f.recipient} onChange={set("recipient")} placeholder="例如：林先生" maxLength={60} aria-invalid={Boolean(errors.recipient)} />
              {err("recipient")}
            </label>
            <label className="wh-field">
              <span>
                联系电话 <em>*</em>
              </span>
              <input className="wh-mono" value={f.phone} onChange={set("phone")} inputMode="tel" maxLength={40} aria-invalid={Boolean(errors.phone)} />
              {err("phone")}
            </label>
          </div>
          <div className="wh-grid">
            <label className="wh-field">
              <span>
                免费存放天数 <em>*</em>
              </span>
              <span className="wh-affix">
                <input type="number" min={0} step={1} value={f.freeDays} onChange={set("freeDays")} aria-invalid={Boolean(errors.freeDays)} />
                <span>天</span>
              </span>
              {err("freeDays")}
            </label>
            <div className="wh-field">
              <span id="wh-fee-label">
                超期费用每天和币种 <em>*</em>
              </span>
              <span className="wh-affix wh-affix-both">
                <select value={f.overdueCurrency} onChange={set("overdueCurrency")} aria-label="币种">
                  {WAREHOUSE_CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.symbol} {c.label}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={f.overdueFee}
                  onChange={set("overdueFee")}
                  aria-labelledby="wh-fee-label"
                  aria-invalid={Boolean(errors.overdueFee)}
                />
                <span>/天</span>
              </span>
              <small className="field-hint">不收费填 0</small>
              {err("overdueFee")}
            </div>
          </div>
          <fieldset className="wh-rate">
            <legend>合箱计费（选填）</legend>
            <label className="wh-rate-on">
              <input type="checkbox" checked={f.rateOn} onChange={(e) => setF((p) => ({ ...p, rateOn: e.target.checked }))} />
              按这个仓的价目表设首重 / 续重价格（合箱时会用它估算运费、比较分开寄）
            </label>
            {f.rateOn ? (
              <>
                <div className="wh-rate-grid">
                  <label className="wh-field">
                    <span>计费币种</span>
                    <select value={f.rateCurrency} onChange={set("rateCurrency")}>
                      {WAREHOUSE_CURRENCIES.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.symbol} {c.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {RATE_FIELDS.map((rf) => {
                    const key = rateFormKey(`rate.${rf.key}`)!;
                    return (
                      <label key={rf.key} className="wh-field">
                        <span>
                          {rf.label}
                          {rf.key === "serviceFee" ? "（不收填 0）" : <em> *</em>}
                        </span>
                        <span className="wh-affix">
                          <input
                            type="number"
                            min={0}
                            step={rf.unit === "kg" ? "0.1" : "0.01"}
                            inputMode="decimal"
                            value={String(f[key])}
                            onChange={set(key)}
                            aria-invalid={Boolean(errors[key])}
                          />
                          <span>{rf.unit === "kg" ? "kg" : currencySymbol(f.rateCurrency).trim()}</span>
                        </span>
                        {err(key)}
                      </label>
                    );
                  })}
                </div>
                <small className="field-hint">
                  重量不超过首重收首重费；超出的部分按续重单位向上取整，每个单位收一次续重费。体积重和附加费不算，只是估算。
                </small>
              </>
            ) : null}
          </fieldset>
          <label className="wh-field">
            <span>关联服务商（可不填）</span>
            <select value={f.forwarder} onChange={set("forwarder")}>
              <option value="">不关联（自定义仓）</option>
              {FORWARDER_TABS.filter((t) => t.id !== "other").map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <small className="field-hint">填了就算这家转运商的服务商仓；在我的转运里给包裹选这个仓时会顺带认成这家。</small>
          </label>
          <label className="wh-field">
            <span className="wh-field-row">
              <span>入仓备注模板</span>
              <small>可用占位符: {NOTE_PLACEHOLDERS.join(" ")}</small>
            </span>
            <textarea className="wh-mono" value={f.noteTemplate} onChange={set("noteTemplate")} rows={3} maxLength={500} />
            <small className="field-hint">预览：{preview}</small>
            {err("noteTemplate")}
          </label>
          <div className="wh-toggle-row">
            <div>
              <strong>启用状态</strong>
              <small>开启后该仓库将显示在包裹新增时的可用仓库列表中</small>
            </div>
            <label className="wh-switch">
              <input type="checkbox" checked={f.active} onChange={(e) => setF((p) => ({ ...p, active: e.target.checked }))} />
              <span aria-hidden="true" />
              {f.active ? "启用" : "停用"}
            </label>
          </div>
        </div>
        {formErr ? (
          <p className="form-msg form-msg-error wh-form-err" role="alert">
            {formErr}
          </p>
        ) : null}
        <div className="wh-actions">
          {editing && onToggleActive && initial ? (
            <button type="button" className={initial.active ? "btn-ghost danger wh-actions-left" : "btn-ghost wh-actions-left"} disabled={busy} onClick={onToggleActive}>
              {initial.active ? "⊘ 停用" : "启用"}
            </button>
          ) : null}
          <button type="button" className="btn-secondary" onClick={onCancel}>
            取消
          </button>
          <button type="submit" className="btn-primary" aria-busy={saving || undefined} disabled={saving}>
            {saving ? "保存中…" : editing ? "保存修改" : "保存仓库"}
          </button>
        </div>
      </form>
    </section>
  );
}
