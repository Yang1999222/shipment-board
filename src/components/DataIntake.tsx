import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { copyText } from "../lib/aboutApi.ts";
import { fetchMailState, mailPullSummary, mailStateKey, pullMail } from "../lib/mailApi.ts";
import { mailboxesText, saveMailAuto, type BoardSettings } from "../lib/settingsApi.ts";
import { intakeExamples } from "../lib/dataIntake.ts";
import { MailSampleCard } from "./MailSampleCard.tsx";
import { MailSenders } from "./MailSenders.tsx";
import { MailSettingsCard } from "./MailSettingsCard.tsx";

/**
 * 设置 →「数据接入」(v1.7.2 layout): three plain cards — paste it yourself,
 * a mailbox (filled in here since v2.27.0: MailSettingsCard; .env still works),
 * a script — and the API details for script writers folded away under one
 * <details>, with one example shown at a time.
 */
export function DataIntake({
  settings,
  onOpenTools,
  onMailChanged,
  onSettings,
  onSynced,
}: {
  settings: BoardSettings;
  onOpenTools?: () => void;
  /** v2.27.0 设置页保存 / 清除邮箱后刷新设置 */
  onMailChanged?: () => void;
  /** v2.38.0 改了自动 / 手动后的新设置 */
  onSettings?: (next: BoardSettings) => void;
  /** v2.38.0「立即拉取」拉到新邮件后刷新看板 */
  onSynced?: () => void | Promise<void>;
}) {
  const base = typeof window === "undefined" ? "http://127.0.0.1:43125" : window.location.origin;
  const auth = settings.access.authRequired;
  const mail = settings.mail.configured;
  // v2.38.0 自动 / 手动；旧服务端不发 auto，当自动
  const mailAuto = settings.mail.auto !== false;
  const qc = useQueryClient();
  const live = useQuery({ queryKey: mailStateKey, queryFn: fetchMailState, enabled: Boolean(settings.mail) });
  const enabled = (live.data?.mailboxes ?? []).filter((m) => m.enabled);
  const paused = enabled.filter((m) => m.paused).map((m) => m.label);
  const [modeBusy, setModeBusy] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [pullMsg, setPullMsg] = useState("");
  const [shell, setShell] = useState<"powershell" | "curl">("powershell");
  const [copied, setCopied] = useState("");

  const examples = intakeExamples(base, auth);
  const example = examples[shell];

  async function setMode(auto: boolean) {
    if (auto === mailAuto || modeBusy) return;
    setModeBusy(true);
    setPullMsg("");
    try {
      onSettings?.(await saveMailAuto(auto));
    } catch (err) {
      setPullMsg(err instanceof Error ? err.message : "没改成，请再试一次");
    } finally {
      setModeBusy(false);
    }
  }

  async function pullNow() {
    setPulling(true);
    setPullMsg("正在拉取新邮件…");
    try {
      const r = await pullMail({ window: null, unreadOnly: false });
      setPullMsg(mailPullSummary(r));
      if (r.ok && r.inserted) await onSynced?.();
    } catch (err) {
      setPullMsg(err instanceof Error ? err.message : "拉取失败");
    } finally {
      setPulling(false);
      void qc.invalidateQueries({ queryKey: mailStateKey });
    }
  }

  async function copy(label: string, text: string) {
    setCopied((await copyText(text)) ? `已复制${label}` : "复制失败，请手动选中复制");
  }

  return (
    <div className="data-intake">
      <p className="field-hint">订单和物流信息有三种进来的方式，用哪种都行，也可以一起用。</p>

      <ul className="data-intake-ways">
        <li className="data-intake-way">
          <span className="data-intake-way-num" aria-hidden="true">1</span>
          <div>
            <span className="data-intake-way-head">
              <b>自己粘贴</b>
              <span className="data-intake-tag">最常用</span>
            </span>
            <p>收到购物或物流邮件，复制正文粘进「手动导入」，看板自动认出订单号和运单号。</p>
            {onOpenTools ? (
              <button type="button" className="btn-secondary btn-sm" onClick={onOpenTools}>
                去手动导入
              </button>
            ) : (
              <p className="field-hint">位置：侧栏「更多 → 录入与运维 → 手动导入」。</p>
            )}
          </div>
        </li>
        <li className="data-intake-way">
          <span className="data-intake-way-num" aria-hidden="true">2</span>
          <div>
            <span className="data-intake-way-head">
              <b>自动读邮箱</b>
              <span className="data-intake-tag" data-tone={mail ? "ok" : undefined}>
                {mail ? "已接入" : "未接入"}
              </span>
            </span>
            <p>
              {!mail
                ? "在下面填邮箱地址和授权码，测试连接通过后保存，新邮件就会自动进来。可以接好几个邮箱。"
                : mailAuto
                  ? paused.length
                    ? `${paused.join("、")} 登录失败，暂时没在读，原因写在下面那一行。${paused.length < enabled.length ? "其他邮箱照常读。" : ""}`
                    : `正在读 ${mailboxesText(settings.mail, "已设置的邮箱")}，新邮件会自动进来，不用你操作。`
                  : `${mailboxesText(settings.mail, "已设置的邮箱")} 现在是手动：只有你点「立即拉取」时才读新邮件。`}
            </p>
            {mail ? (
              <div className="data-intake-mail-mode">
                <div className="data-intake-modes" role="radiogroup" aria-label="读邮件的方式">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mailAuto}
                    disabled={modeBusy}
                    onClick={() => void setMode(true)}
                  >
                    自动
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!mailAuto}
                    disabled={modeBusy}
                    onClick={() => void setMode(false)}
                  >
                    手动
                  </button>
                </div>
                <button type="button" className="btn-secondary btn-sm" disabled={pulling} onClick={() => void pullNow()}>
                  {pulling ? "拉取中…" : "立即拉取新邮件"}
                </button>
              </div>
            ) : null}
            {mail ? (
              <p className="field-hint">
                {mailAuto
                  ? "自动：按「同步时间」定时读。手动：定时同步跳过邮箱，只在你点拉取（或「立刻同步」）时读。"
                  : "改回「自动」后，下次定时同步会接着上次读到的地方继续。"}
                {onOpenTools ? " 要拉指定日期的邮件，去「录入与运维」。" : ""}
              </p>
            ) : null}
            {pullMsg ? (
              <p className="data-intake-pull-msg" role="status">
                {pullMsg}
              </p>
            ) : null}
            <p className="field-hint">
              「录入与运维」显示「需重新授权」时：到邮箱网页版重新生成授权码，在下面那个邮箱上点「修改 → 更换」，填新的再保存。
            </p>
          </div>
        </li>
        <li className="data-intake-way">
          <span className="data-intake-way-num" aria-hidden="true">3</span>
          <div>
            <span className="data-intake-way-head">
              <b>用脚本推送</b>
              <span className="data-intake-tag">会写脚本时用</span>
            </span>
            <p>邮箱转发规则、自动化工具或你自己的脚本，把邮件内容发给看板。用法见下面。</p>
          </div>
        </li>
      </ul>

      <MailSettingsCard onChanged={onMailChanged} />
      <MailSenders />

      <p className="field-hint">认得出的直接建单或更新，拿不准的进「核实队列」等你确认；同一封内容只收一次。</p>

      <MailSampleCard />

      <details className="data-intake-dev">
        <summary>脚本推送的接口说明</summary>

        <div className="data-intake-dev-body">
          <dl className="data-intake-facts">
            <dt>地址</dt>
            <dd>
              <code>{base}/api/source-records</code>
            </dd>
            <dt>密码</dt>
            <dd>
              {auth ? (
                <>
                  请求头带 <code>X-Board-Token: 访问密码</code>
                </>
              ) : (
                "不用（没设访问密码，只有这台电脑上的程序能调用）"
              )}
            </dd>
            <dt>内容</dt>
            <dd>
              JSON：<code>subject</code> 标题、<code>text</code> 正文（必填）、<code>externalId</code> 邮件编号（防重复，可不填）
            </dd>
          </dl>

          <div className="data-intake-example">
            <div className="data-intake-example-head">
              <div className="data-intake-tabs" role="tablist" aria-label="示例">
                <button
                  type="button"
                  role="tab"
                  aria-selected={shell === "powershell"}
                  onClick={() => setShell("powershell")}
                >
                  Windows PowerShell
                </button>
                <button type="button" role="tab" aria-selected={shell === "curl"} onClick={() => setShell("curl")}>
                  curl
                </button>
              </div>
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => void copy(shell === "curl" ? " curl 示例" : " PowerShell 示例", example)}
              >
                复制
              </button>
            </div>
            <pre>{example}</pre>
          </div>
          {copied ? (
            <p className="form-msg" role="status">
              {copied}
            </p>
          ) : null}

          <p className="field-hint">其他接口（直接建订单、加运单、读出订单）：</p>
          <table className="data-intake-table">
            <tbody>
              <tr>
                <td>建订单</td>
                <td>
                  <code>POST /api/orders</code>
                </td>
              </tr>
              <tr>
                <td>给订单加运单</td>
                <td>
                  <code>POST /api/orders/订单号/packages</code>
                </td>
              </tr>
              <tr>
                <td>一次推多封邮件</td>
                <td>
                  <code>POST /api/source-records</code>，内容写 <code>{"{ items: [ … ] }"}</code>，最多 50 封
                </td>
              </tr>
              <tr>
                <td>读出全部订单</td>
                <td>
                  <code>GET /api/orders</code> · 导出 <code>GET /api/ledger/export</code>
                </td>
              </tr>
            </tbody>
          </table>
          <p className="field-hint">字段的完整说明见 README「数据接入」。</p>
        </div>
      </details>
    </div>
  );
}
