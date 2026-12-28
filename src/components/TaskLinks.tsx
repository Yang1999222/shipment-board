import { useEffect, useRef, useState } from "react";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import { startGoogleConnect, type GoogleStatus } from "../lib/googleApi.ts";
import { openBlankPopup, safeExternalUrl } from "../lib/safeUrl.ts";
import {
  addTaskLinks,
  linkKind,
  looksLikeUrl,
  removeTaskLink,
  searchDriveFiles,
  type DriveFile,
  type TaskLink,
} from "../lib/taskLinksApi.ts";

const SEARCH_DEBOUNCE_MS = 300;
const GOOGLE_OAUTH_HOSTS = ["accounts.google.com"] as const;

/**
 * 待办的「关联文档」（v2.8.0，Stitch「日历 · 事项关联文档」）：已关联的列表 +
 * 「关联 Google 文档」选择框（搜云端硬盘 / 最近使用 / 粘贴链接）。
 */
export function TaskLinks({
  taskId,
  links,
  google,
  onChanged,
}: {
  taskId: string;
  links: TaskLink[];
  google: GoogleStatus | null;
  onChanged: () => void;
}) {
  const [picking, setPicking] = useState(false);
  const [msg, setMsg] = useState("");
  const attached =
    google?.connected && !google.expired && google.calendar.enabled && google.calendar.kinds.includes("task") && links.some((l) => l.fileId);

  /** 正在取消关联的那条：连点两次，第二次会报「失败」 */
  const [removing, setRemoving] = useState("");

  async function unlink(l: TaskLink) {
    setRemoving(l.id);
    setMsg("");
    if (await removeTaskLink(l.id)) onChanged();
    else setMsg("取消关联失败，稍后再试");
    setRemoving("");
  }

  return (
    <div className="task-links">
      {links.length ? (
        <>
          <div className="task-links-head">
            <span>关联文档</span>
            {attached ? <small>已附加到 Google 日历日程</small> : null}
          </div>
          <ul>
            {links.map((l) => {
              const k = linkKind(l.mimeType, l.url);
              const href = safeExternalUrl(l.url);
              return (
                <li key={l.id}>
                  <span className="task-link-icon" aria-hidden="true">
                    {k.icon}
                  </span>
                  <span className="task-link-main">
                    <span className="task-link-title">{l.title}</span>
                    <small>
                      <span className="task-link-kind">{k.label}</span>
                      {l.modifiedAt ? ` ${formatRelativeZh(l.modifiedAt)}修改` : ""}
                    </small>
                  </span>
                  {href ? (
                    <a href={href} target="_blank" rel="noreferrer noopener">
                      打开
                    </a>
                  ) : (
                    <span className="field-hint" title="链接协议不安全，已禁止打开">
                      无效链接
                    </span>
                  )}
                  <button type="button" className="task-link-x" aria-label={`取消关联 ${l.title}`} disabled={removing === l.id} onClick={() => void unlink(l)}>
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {picking ? (
        <LinkPicker
          taskId={taskId}
          google={google}
          onClose={() => setPicking(false)}
          onLinked={() => {
            setPicking(false);
            onChanged();
          }}
        />
      ) : (
        <button type="button" className="task-links-add" onClick={() => setPicking(true)}>
          ＋ 关联 Google 文档
        </button>
      )}
      {msg ? <p className="form-msg form-msg-error">{msg}</p> : null}
    </div>
  );
}

function LinkPicker({
  taskId,
  google,
  onClose,
  onLinked,
}: {
  taskId: string;
  google: GoogleStatus | null;
  onClose: () => void;
  onLinked: () => void;
}) {
  const [q, setQ] = useState("");
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [chosen, setChosen] = useState<Map<string, DriveFile>>(new Map());
  const [loading, setLoading] = useState(false);
  const [msg, setMsgState] = useState({ text: "", bad: false });
  const setMsg = (text: string, bad = false) => setMsgState({ text, bad });
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const canSearch = Boolean(google?.driveAccess);
  const isUrl = looksLikeUrl(q);

  useEffect(() => {
    if (!canSearch || isUrl) return;
    const mine = ++seq.current;
    const t = setTimeout(() => {
      setLoading(true);
      void searchDriveFiles(q.trim())
        .then((r) => {
          if (mine !== seq.current) return;
          setFiles(r.files);
          setMsg(r.ok ? "" : r.message || "搜索失败", !r.ok);
        })
        .finally(() => {
          if (mine === seq.current) setLoading(false);
        });
    }, q ? SEARCH_DEBOUNCE_MS : 0);
    return () => clearTimeout(t);
  }, [q, canSearch, isUrl]);

  function toggle(f: DriveFile) {
    setChosen((prev) => {
      const next = new Map(prev);
      if (next.has(f.id)) next.delete(f.id);
      else next.set(f.id, f);
      return next;
    });
  }

  async function link() {
    setBusy(true);
    setMsg("");
    try {
      const r = await addTaskLinks(taskId, isUrl ? { urls: [q.trim()] } : { files: [...chosen.values()] });
      if (r.ok) onLinked();
      else setMsg(r.message || "关联失败", true);
    } finally {
      setBusy(false);
    }
  }

  async function allowDrive() {
    const win = openBlankPopup();
    // 连点会开出两个 Google 窗口
    setBusy(true);
    setMsg("");
    const r = await startGoogleConnect(["drive"]);
    setBusy(false);
    const safeUrl = r.ok && r.url ? safeExternalUrl(r.url, GOOGLE_OAUTH_HOSTS) : null;
    if (safeUrl) {
      if (win) win.location.href = safeUrl;
      setMsg("在打开的 Google 页面上同意后，回到这里重新点「关联 Google 文档」。");
    } else {
      win?.close();
      setMsg(r.ok && r.url ? "授权地址异常，已阻止跳转" : r.message || "没能开始授权", true);
    }
  }

  const count = isUrl ? 1 : chosen.size;

  return (
    <div className="link-picker" role="dialog" aria-label="关联 Google 文档">
      <input
        type="search"
        autoFocus
        value={q}
        placeholder={canSearch ? "搜索云端硬盘文档，或粘贴链接" : "粘贴 Google 文档或其他 https 链接"}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          if (e.key === "Enter" && count && !busy) void link();
        }}
        aria-label="搜索或粘贴链接"
      />
      {isUrl ? (
        <p className="link-picker-label">关联这个链接（{linkKind(null, q).label}）</p>
      ) : canSearch ? (
        <>
          <p className="link-picker-label">{q.trim() ? (loading ? "搜索中…" : `搜索结果（${files.length}）`) : "最近使用的文档"}</p>
          <ul className="link-picker-list">
            {files.map((f) => {
              const k = linkKind(f.mimeType, f.webViewLink);
              return (
                <li key={f.id}>
                  <label>
                    <input type="checkbox" checked={chosen.has(f.id)} onChange={() => toggle(f)} />
                    <span className="task-link-icon" aria-hidden="true">
                      {k.icon}
                    </span>
                    <span className="task-link-main">
                      <span className="task-link-title">{f.name}</span>
                      <small>
                        {k.label}
                        {f.modifiedTime ? ` · ${formatRelativeZh(f.modifiedTime)}修改` : ""}
                      </small>
                    </span>
                  </label>
                </li>
              );
            })}
            {!loading && !files.length && !msg.bad ? <li className="field-hint">没有找到，换个关键词，或直接粘贴链接。</li> : null}
          </ul>
        </>
      ) : (
        <div className="link-picker-need">
          {google?.connected && !google.expired ? (
            <>
              <p>要搜索云端硬盘，需要再允许看板读取文件名（看不到文件内容）。也可以直接粘贴链接。</p>
              <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void allowDrive()}>
                {busy ? "正在打开 Google…" : "允许读取云端硬盘文件名"}
              </button>
            </>
          ) : (
            <p>可以直接粘贴链接。要搜索云端硬盘，先在日历上方「Google 日历」里连接 Google 账号。</p>
          )}
        </div>
      )}
      {msg.text ? (
        <p className={msg.bad ? "form-msg form-msg-error" : "form-msg"} role={msg.bad ? "alert" : "status"}>
          {msg.text}
        </p>
      ) : null}
      <div className="link-picker-foot">
        <button type="button" className="btn-ghost btn-sm" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-primary btn-sm" disabled={!count || busy} onClick={() => void link()}>
          关联{count > 1 ? ` ${count} 个` : ""}
        </button>
      </div>
    </div>
  );
}
