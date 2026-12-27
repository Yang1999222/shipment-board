import { BrandSettings } from "../components/BrandSettings.tsx";
import { CategorySettings } from "../components/CategorySettings.tsx";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { UpdatePanel } from "../components/UpdatePanel.tsx";
import { SyncSchedulePicker } from "../components/SyncSchedulePicker.tsx";
import { formatSyncClock } from "../lib/syncHealth.ts";
import { AboutCard } from "../components/AboutCard.tsx";
import { BackupSettings } from "../components/BackupSettings.tsx";
import { AccessSettings } from "../components/AccessSettings.tsx";
import { DataIntake } from "../components/DataIntake.tsx";
import { MembersSettings } from "../components/MembersSettings.tsx";
import { StorageSettings } from "../components/StorageSettings.tsx";
import { ThemePicker } from "../components/ThemePicker.tsx";
import { TrackPollPicker } from "../components/TrackPollPicker.tsx";
import { TrashSettings } from "../components/TrashSettings.tsx";
import { TaskSyncSettings } from "../components/TaskSyncSettings.tsx";
import { TagSettings } from "../components/TagSettings.tsx";
import { AiModelSettings } from "../components/AiModelSettings.tsx";
import { AiLogSettings } from "../components/AiLogSettings.tsx";
import { SalesChannelsSettings } from "../components/SalesChannelsSettings.tsx";
import { PAGE_VERSION } from "../lib/aboutApi.ts";
import { mailboxesText, pollLabel, type BoardSettings, fetchSettings, fetchUpdateStatus, newerUpdate } from "../lib/settingsApi.ts";
import { takeSettingsSection } from "../lib/settingsNav.ts";

type SettingsSectionId =
  | "intake"
  | "track"
  | "sync"
  | "provider"
  | "storage"
  | "tags"
  | "backup"
  | "trash"
  | "access"
  | "members"
  | "update"
  | "about"
  | "ai"
  | "ailog"
  | "channels"
  | "tasksync";

const SETTINGS_DIR: {
  id: SettingsSectionId;
  /** 0：不编号（最近删除、标签与分类，Stitch 目录里没有序号，显示图标） */
  index: number;
  title: string;
  blurb: (s: BoardSettings) => string;
  cta: (s: BoardSettings) => string;
}[] = [
  {
    id: "intake",
    index: 1,
    title: "数据接入",
    blurb: (s) =>
      s.mail.configured
        ? `已绑定邮箱（${mailboxesText(s.mail, "已配置")}），也可经录入页导入或 API 推送。`
        : "绑定转运商通知邮箱，或经录入页 / API 写入运单。",
    cta: () => "管理接入",
  },
  {
    id: "track",
    index: 2,
    title: "自动查件",
    blurb: (s) =>
      s.track.pollMinutes
        ? `在途运单按 ${pollLabel(s.track.pollMinutes)} 自动轮询轨迹。`
        : "自动查件已关闭；可按需开启轮询间隔。",
    cta: (s) => (s.track.pollMinutes ? "已开启" : "去开启"),
  },
  {
    id: "sync",
    index: 3,
    title: "同步时间",
    blurb: (s) =>
      s.sync
        ? `系统同步（邮件 + 查件 + 汇率）：${s.sync.label}${s.sync.nextAt ? ` · 下次 ${formatSyncClock(s.sync.nextAt)}` : ""}`
        : "选择系统什么时候自动同步。",
    cta: () => "选择时间",
  },
  {
    id: "provider",
    index: 4,
    title: "供应商入口",
    blurb: (s) =>
      `当前查件：${s.provider.activeName}${s.provider.isMock ? "（模拟）" : ""}。可切换 TrackingMore 等物流 key。`,
    cta: () => "查看供应商",
  },
  {
    id: "storage",
    index: 5,
    title: "存放",
    blurb: (s) =>
      s.storage.pending
        ? `已选择新目录，重启后生效：${s.storage.pending.to}`
        : `本地数据目录 · ${s.storage.dataDir.current}`,
    cta: () => "管理存放",
  },
  {
    id: "tags",
    index: 0,
    title: "标签与分类",
    blurb: () =>
      "货物分类（两级，是什么）、品牌（按商品名自动认）、压货天数，和转运标签（带电、易碎、液体…，怎么运）。清单可按分类和标签筛选，合箱时提示冲突。",
    cta: () => "管理标签",
  },
  {
    id: "backup",
    index: 6,
    title: "备份",
    blurb: () => "每天自动备份，可加密、可再放一份到网盘或 NAS；也能恢复到某一份。",
    cta: () => "立即备份",
  },
  {
    id: "trash",
    index: 0,
    title: "最近删除",
    blurb: () => "删除的运单在此保留 30 天，可恢复或永久删除，到期后自动清除。",
    cta: () => "查看",
  },
  {
    id: "access",
    index: 7,
    title: "访问登录",
    blurb: (s) =>
      s.access.authRequired
        ? "已开启本地口令保护；可修改口令与局域网访问。"
        : "未设置访问口令；可按需开启登录保护。",
    cta: () => "修改口令",
  },
  {
    id: "members",
    index: 8,
    title: "成员",
    blurb: (s) =>
      s.access.authRequired ? "管理可登录本看板的成员账号。" : "开启访问口令后可添加成员。",
    cta: () => "成员管理",
  },
  {
    id: "update",
    index: 9,
    title: "版本更新",
    blurb: (s) =>
      s.update?.available && s.update.latest
        ? `有新版本 v${s.update.latest}（现在 v${s.update.current}），可以在这里直接升级。`
        : `现在 v${PAGE_VERSION}。检查 GitHub 上有没有新版本，有就一键升级。`,
    cta: (s) => (s.update?.available ? "去升级" : "检查更新"),
  },
  {
    id: "about",
    index: 10,
    title: "关于",
    blurb: () => `物流进度 v${PAGE_VERSION} · 版本、路径与诊断信息。`,
    cta: () => "查看详情",
  },
  {
    id: "ai",
    index: 11,
    title: "AI 模型",
    blurb: () => "接入 Claude、DeepSeek、Gemini、通义千问、Kimi、智谱、自己加的兼容接口或本地 Ollama；按功能选模型、发送前脱敏、设月度预算。Key 只存在本机。",
    cta: () => "配置模型",
  },
  {
    id: "ailog",
    index: 12,
    title: "AI 操作日志",
    blurb: () => "AI 每次调用的摘要、模型、用量和费用，保存 90 天，不存对话原文。",
    cta: () => "查看日志",
  },
  {
    id: "channels",
    index: 13,
    title: "销售渠道",
    blurb: () => "闲鱼、淘宝、京东等卖货的渠道：手续费率、有没有商家编码、导入表格的列对应。",
    cta: () => "管理渠道",
  },
  {
    id: "tasksync",
    index: 14,
    title: "待办对接",
    blurb: () => "把飞书、Notion、Google Tasks 里没完成的待办拉进看板，完成和截止两边同步。",
    cta: () => "管理对接",
  },
];

/** 设置: Stitch directory + compact cards; full sections expand without removing features. */
export function SettingsPage({
  onOpenUncategorized,
  settings: saved,
  loadError,
  onSettings,
  onOpenProviders,
  onOpenWizard,
  onOpenTools,
  onRestoreDeleted,
  onNotify,
  onOrdersChanged,
}: {
  /** v2.37.0 删标签 / 调顺序后刷新订单列表 */
  onOrdersChanged?: () => void | Promise<void>;
  /** v2.47.0 「未分类 · 批量分类」：到清单筛出未分类 */
  onOpenUncategorized?: () => void;
  /** v2.31.0 最近删除 · 恢复（App 的 restoreDeleted，提示条带「查看」）。 */
  onRestoreDeleted?: (ids: string[]) => Promise<boolean>;
  onNotify?: (text: string, tone?: "ok" | "error") => void;
  settings: BoardSettings | null;
  loadError: string;
  onSettings: (next: BoardSettings) => void;
  onOpenProviders: () => void;
  onOpenWizard: () => void;
  onOpenTools?: () => void;
}) {
  const dirLabelId = useId();
  const [preset] = useState(() => takeSettingsSection() as SettingsSectionId | null);
  const [active, setActive] = useState<SettingsSectionId>(preset || "intake");
  const [expanded, setExpanded] = useState<SettingsSectionId | null>(preset);

  const scrolledTo = useRef<SettingsSectionId | null>(null);
  useEffect(() => {
    // 从别的页面回来时不再滚：回到离开时的位置
    if (scrolledTo.current === expanded) return;
    scrolledTo.current = expanded;
    if (!expanded) return;
    const el = document.getElementById(`settings-panel-${expanded}`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [expanded]);

  // v3.4.2 打开设置页就看一眼有没有新版本：看板自己半天才查一次，刚发布的会显示不出来
  const look = useQuery({ queryKey: ["updateLook"], queryFn: () => fetchUpdateStatus("auto"), enabled: Boolean(saved?.update), staleTime: 0, retry: false });
  const settings = saved && { ...saved, update: newerUpdate(saved.update, look.data?.update) ?? undefined };

  if (loadError) {
    return (
      <p className="form-msg form-msg-error" role="alert">
        读不到设置：{loadError}
      </p>
    );
  }
  if (!settings) return <p className="field-hint">加载中…</p>;

  function openSection(id: SettingsSectionId) {
    setActive(id);
    if (id === "provider") {
      onOpenProviders();
      return;
    }
    setExpanded(id);
  }

  return (
    <section className="section settings-page settings-stitch" aria-labelledby="settings-heading">
      <h2 id="settings-heading" className="visually-hidden">
        设置
      </h2>

      <section className="settings-card settings-theme-card" aria-labelledby="settings-theme">
        <div className="settings-card-head">
          <h3 id="settings-theme">界面配色</h3>
        </div>
        <ThemePicker />
      </section>

      <div className="settings-stitch-split">
        <nav className="settings-dir" aria-labelledby={dirLabelId}>
          <h3 id={dirLabelId}>设置目录</h3>
          <ol className="settings-dir-list">
            {SETTINGS_DIR.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="settings-dir-item"
                  aria-current={active === item.id ? "true" : undefined}
                  onClick={() => {
                    setActive(item.id);
                    setExpanded(item.id);
                  }}
                >
                  <span className="settings-dir-index" data-blank={item.index ? undefined : "1"} data-kind={item.id}>
                    {item.index || (item.id === "tags" ? <TagGlyph /> : <TrashGlyph />)}
                  </span>
                  <span className="settings-dir-title">{item.title}</span>
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <div className="settings-compact-stack">
          {SETTINGS_DIR.map((item) => {
            const isOpen = expanded === item.id;
            const ctaTone =
              (item.id === "track" && settings.track.pollMinutes) || (item.id === "update" && settings.update?.available)
                ? "ok"
                : undefined;
            return (
              <article
                key={item.id}
                id={`settings-panel-${item.id}`}
                className="settings-compact-card"
                data-active={active === item.id ? "1" : undefined}
                data-open={isOpen ? "1" : undefined}
                aria-labelledby={`settings-compact-${item.id}`}
              >
                <div className="settings-compact-row">
                  <div className="settings-compact-copy">
                    <h3 id={`settings-compact-${item.id}`}>
                      <span className="settings-compact-index" data-blank={item.index ? undefined : "1"} data-kind={item.id}>
                        {item.index || (item.id === "tags" ? <TagGlyph /> : <TrashGlyph />)}
                      </span>
                      {item.title}
                    </h3>
                    <p>{item.blurb(settings)}</p>
                  </div>
                  <button
                    type="button"
                    className={ctaTone === "ok" ? "btn-secondary btn-sm" : "btn-ghost btn-sm"}
                    data-tone={ctaTone}
                    onClick={() => openSection(item.id)}
                  >
                    {item.cta(settings)}
                  </button>
                </div>

                {isOpen ? (
                  <div className="settings-compact-body">
                    {item.id === "intake" ? (
                      <>
                        {settings.mail.configured ? (
                          <span className="provider-badge" data-tone="ok">
                            {settings.mail.source === "env" ? ".env 邮箱已接入" : "邮箱已接入"}
                          </span>
                        ) : null}
                        <DataIntake
                          settings={settings}
                          onOpenTools={onOpenTools}
                          onMailChanged={() => void fetchSettings().then(onSettings).catch(() => {})}
                          onSettings={onSettings}
                          onSynced={onOrdersChanged}
                        />
                      </>
                    ) : null}
                    {item.id === "track" ? (
                      <TrackPollPicker settings={settings} onSaved={onSettings} id="settings-track-poll" />
                    ) : null}
                    {item.id === "sync" ? <SyncSchedulePicker settings={settings} onSaved={onSettings} /> : null}
                    {item.id === "update" ? <UpdatePanel settings={settings} looking={look.isFetching} /> : null}
                    {item.id === "provider" ? (
                      <>
                        <p className="field-hint">
                          现在查件用：<strong>{settings.provider.activeName}</strong>
                          {settings.provider.isMock
                            ? "（返回的是模拟轨迹，填好一家的 key 才是真实物流信息）"
                            : ""}
                        </p>
                        <div className="provider-actions">
                          <button type="button" className="btn-secondary btn-sm" onClick={onOpenProviders}>
                            去填物流 key
                          </button>
                        </div>
                      </>
                    ) : null}
                    {item.id === "storage" ? (
                      <>
                        {settings.storage.pending ? <span className="provider-badge">重启后生效</span> : null}
                        <StorageSettings settings={settings} onSaved={onSettings} />
                      </>
                    ) : null}
                    {item.id === "backup" ? <BackupSettings /> : null}
                    {item.id === "ai" ? (
                      <AiModelSettings
                        onNotify={onNotify}
                        onOpenLogs={() => {
                          setActive("ailog");
                          setExpanded("ailog");
                        }}
                      />
                    ) : null}
                    {item.id === "ailog" ? <AiLogSettings /> : null}
                    {item.id === "tasksync" ? <TaskSyncSettings onChanged={onOrdersChanged} /> : null}
                    {item.id === "channels" ? <SalesChannelsSettings /> : null}
                    {item.id === "tags" ? (
                      <>
                        <h4 className="catset-section-h">货物分类（是什么）</h4>
                        <CategorySettings onChanged={onOrdersChanged} onOpenUncategorized={onOpenUncategorized} onNotify={onNotify} />
                        <h4 className="catset-section-h">品牌和压货天数</h4>
                        <BrandSettings onNotify={onNotify} />
                        <h4 className="catset-section-h">转运标签（怎么运）</h4>
                        <TagSettings onChanged={onOrdersChanged} onNotify={onNotify} />
                      </>
                    ) : null}
                    {item.id === "trash" ? (
                      <TrashSettings
                        onRestore={onRestoreDeleted || (async () => false)}
                        onNotify={onNotify || (() => undefined)}
                      />
                    ) : null}
                    {item.id === "access" ? (
                      <>
                        {settings.access.authRequired ? <span className="provider-badge">需要密码</span> : null}
                        <AccessSettings settings={settings} />
                      </>
                    ) : null}
                    {item.id === "members" ? (
                      <MembersSettings authRequired={settings.access.authRequired} onNotify={onNotify} />
                    ) : null}
                    {item.id === "about" ? (
                      <>
                        <AboutCard />
                        <div className="settings-wizard-row">
                          <p className="field-hint">按步骤重新走一遍：数据怎么进来 → 物流供应商 → 自动查件。</p>
                          <button type="button" className="btn-ghost btn-sm" onClick={onOpenWizard}>
                            打开初始设置向导
                          </button>
                        </div>
                      </>
                    ) : null}
                    <div className="settings-compact-foot">
                      <button type="button" className="btn-ghost btn-sm" onClick={() => setExpanded(null)}>
                        收起
                      </button>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function TagGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9-9-9z" />
      <circle cx="8" cy="8" r="1.5" />
    </svg>
  );
}

function TrashGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7h16M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
    </svg>
  );
}
