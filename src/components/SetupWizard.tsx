import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_WORKSPACE_NAME,
  readBaseCurrency,
  readWorkspaceName,
  writeBaseCurrency,
  writeWorkspaceName,
} from "../lib/boardProfile.ts";
import { syncMail } from "../lib/mailApi.ts";
import { mailboxesText, setSetupDone, type BoardSettings } from "../lib/settingsApi.ts";
import { GateChrome } from "./GateChrome.tsx";
import { TrackPollPicker } from "./TrackPollPicker.tsx";

/** Stitch _17: three progress segments (workspace → providers → done). */
const STEPS = ["工作区与口令", "物流与查件", "核对完成"] as const;

const STEP_SUBTITLE: Record<(typeof STEPS)[number], string> = {
  工作区与口令: "完成基础工作区设置后，即可开始录入运单与追踪物流动态",
  物流与查件: "确认数据入口与查件通道，便于追踪物流动态",
  核对完成: "设定自动检测周期后即可进入主界面",
};

/**
 * 初始设置向导: first open or from 设置.
 * Stitch _17 full-page GateChrome; step 1 matches workspace / currency / password chrome.
 * Access password itself stays in .env (BOARD_API_TOKEN); the field is a reminder only.
 */
export function SetupWizard({
  settings,
  onSettings,
  onClose,
  onOpenProviders,
  onSynced,
}: {
  settings: BoardSettings;
  onSettings: (next: BoardSettings) => void;
  onClose: () => void;
  onOpenProviders: () => void;
  onSynced: () => void | Promise<void>;
}) {
  const [step, setStep] = useState(0);
  const [workspace, setWorkspace] = useState(() => readWorkspaceName());
  const [currency, setCurrency] = useState(() => readBaseCurrency());
  const [passHint, setPassHint] = useState("");
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [err, setErr] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  async function finish(then?: () => void) {
    setErr("");
    try {
      onSettings(await setSetupDone(true));
      onClose();
      then?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  function saveWorkspaceStep() {
    writeWorkspaceName(workspace.trim() || DEFAULT_WORKSPACE_NAME);
    writeBaseCurrency(currency);
    setStep(1);
  }

  async function runSync() {
    setSyncBusy(true);
    setSyncMsg(null);
    try {
      const r = await syncMail({ mode: "manual" });
      setSyncMsg(
        r.ok
          ? { ok: true, text: `同步完成：读取 ${r.fetched ?? 0} 封，新增 ${r.inserted ?? 0} 封，已处理 ${r.processed ?? 0} 封。` }
          : { ok: false, text: r.message || "同步失败" },
      );
      await onSynced();
    } catch (e) {
      setSyncMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSyncBusy(false);
    }
  }

  const stepLabel = STEPS[step];
  const stepBadge = `步骤 ${step + 1}/${STEPS.length} ${stepLabel}`;

  return (
    <div className="setup-gate" role="dialog" aria-modal="true" aria-labelledby="setup-title">
      <GateChrome cardClassName="setup-gate-card" footer={<p>物流进度 · 本地工作台数据保存在本机服务端</p>}>
        <div className="setup-progress" aria-hidden="true">
          {STEPS.map((s, i) => (
            <span
              key={s}
              className="setup-progress-bar"
              data-state={i < step ? "done" : i === step ? "current" : undefined}
            />
          ))}
        </div>

        <header className="setup-head setup-head-simple">
          <div className="setup-head-copy">
            <h2 id="setup-title" ref={headingRef} tabIndex={-1} className="gate-title">
              {step === 0 ? "欢迎使用物流进度工作台" : STEPS[step]}
            </h2>
            <p className="gate-lead setup-lede">{STEP_SUBTITLE[STEPS[step]]}</p>
          </div>
        </header>

        <div className="setup-body">
          {step === 0 ? (
            <div className="setup-workspace-form">
              <label className="field">
                <span>工作区名称</span>
                <input
                  value={workspace}
                  onChange={(e) => setWorkspace(e.target.value)}
                  placeholder={DEFAULT_WORKSPACE_NAME}
                  autoComplete="organization"
                />
              </label>
              <label className="field">
                <span>默认结算本位币</span>
                <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  <option value="CNY">CNY - 人民币</option>
                  <option value="USD">USD - 美元</option>
                  <option value="EUR">EUR - 欧元</option>
                  <option value="JPY">JPY - 日元</option>
                  <option value="HKD">HKD - 港币</option>
                </select>
              </label>
              <label className="field">
                <span>设置访问口令</span>
                <input
                  type="password"
                  value={passHint}
                  onChange={(e) => setPassHint(e.target.value)}
                  placeholder="提醒：真实口令在 .env 的 BOARD_API_TOKEN"
                  autoComplete="new-password"
                />
              </label>
              <p className="field-hint">
                口令由服务端环境变量控制；此处填写不会改写 .env。工作区名称与本位币保存在本机浏览器。
              </p>
            </div>
          ) : null}

          {step === 1 ? (
            <>
              <ul className="setup-summary">
                <li>
                  <strong>数据接入</strong>：侧栏「更多 → 录入与运维」手动导入，或
                  <code> POST /api/source-records</code>。
                  {settings.mail.configured
                    ? ` ${mailboxesText(settings.mail, "已设置的邮箱")} 也会自动读取。`
                    : ""}
                </li>
                <li>
                  <strong>查件通道</strong>：现在用 {settings.provider.activeName}
                  {settings.provider.isMock ? "（模拟数据）" : ""}。可在「物流供应商」填 key。
                </li>
              </ul>
              <p className="field-hint">
                支持 TrackingMore、17TRACK、Ship24、AfterShip、快递100、快递鸟、顺丰直连。
              </p>
            </>
          ) : null}

          {step === 2 ? (
            <>
              <TrackPollPicker settings={settings} onSaved={onSettings} id="setup-track-poll" />
              <ul className="setup-summary setup-summary-stitch">
                <li>
                  <span>工作区</span>
                  <strong>{readWorkspaceName()}</strong>
                </li>
                <li>
                  <span>本位币</span>
                  <strong>{readBaseCurrency()}</strong>
                </li>
                <li>
                  <span>查件</span>
                  <strong>
                    {settings.provider.activeName}
                    {settings.provider.isMock ? "（模拟）" : ""}
                  </strong>
                </li>
                <li>
                  <span>自动查件</span>
                  <strong>
                    {settings.track.pollMinutes ? `每 ${settings.track.pollMinutes} 分钟` : "关闭"}
                  </strong>
                </li>
              </ul>
              {settings.mail.configured ? (
                <div className="provider-actions">
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={syncBusy}
                    onClick={() => void runSync()}
                  >
                    {syncBusy ? "正在同步邮件…" : "现在同步一次邮件"}
                  </button>
                </div>
              ) : null}
              {syncMsg ? (
                <p className={`form-msg ${syncMsg.ok ? "form-msg-ok" : "form-msg-error"}`} role="status">
                  {syncMsg.text}
                </p>
              ) : null}
            </>
          ) : null}

          {err ? (
            <p className="form-msg form-msg-error" role="alert">
              {err}
            </p>
          ) : null}
        </div>

        <footer className="setup-foot setup-foot-stitch">
          <span className="setup-step-badge">{stepBadge}</span>
          <div className="setup-nav">
            {step === 0 ? (
              <>
                <button type="button" className="btn-ghost btn-sm" onClick={() => void finish()}>
                  以后再说
                </button>
                <button type="button" className="btn-primary setup-cta-inline" onClick={saveWorkspaceStep}>
                  下一步 →
                </button>
              </>
            ) : null}
            {step === 1 ? (
              <>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setStep(0)}>
                  上一步
                </button>
                <button type="button" className="btn-secondary btn-sm" onClick={() => setStep(2)}>
                  {settings.provider.isMock ? "先用模拟数据" : "下一步"}
                </button>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  onClick={() => void finish(onOpenProviders)}
                >
                  现在去填物流 key
                </button>
              </>
            ) : null}
            {step === 2 ? (
              <>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setStep(1)}>
                  上一步
                </button>
                <button type="button" className="btn-primary setup-cta-inline" onClick={() => void finish()}>
                  完成并进入主界面
                </button>
              </>
            ) : null}
          </div>
        </footer>
      </GateChrome>
    </div>
  );
}
