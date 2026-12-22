import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { SAMPLE_KIND_LABEL, type MailSample, type SampleKind } from "../../shared/domain/mailSample.ts";
import { boardFetch } from "../lib/boardFetch.ts";
import { dateTimeFormat } from "../lib/intlCache.ts";

type MailRow = { id: string; subject: string | null; sender: string | null; receivedAt: string; status: string };

async function getJson<T>(path: string, body?: unknown): Promise<T> {
  const res = await boardFetch(path, {
    cache: "no-store",
    ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; message?: string }) | null;
  if (!res.ok || !data?.ok) throw new Error(data?.message || `没读到（HTTP ${res.status}）`);
  return data;
}

const day = (iso: string) =>
  dateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit" }).format(new Date(iso)).replace("/", "-");

/** v3 复制脱敏样本：识别错的邮件，换掉能认出人的内容后复制给开发者补规则。只在本机处理，不外发。 */
export function MailSampleCard() {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [extraDraft, setExtraDraft] = useState("");
  const [extra, setExtra] = useState<string[]>([]);
  const [copied, setCopied] = useState("");
  const mails = useQuery({
    queryKey: ["mail-samples", q],
    queryFn: () => getJson<{ mails: MailRow[] }>(`/api/mail/samples?q=${encodeURIComponent(q)}`).then((r) => r.mails),
    enabled: open,
  });
  const sample = useQuery({
    queryKey: ["mail-sample", picked, extra],
    queryFn: () => getJson<MailSample & { cut: boolean }>(`/api/mail/samples/${encodeURIComponent(picked!)}`, { extra }),
    enabled: open && Boolean(picked),
    gcTime: 0,
  });
  const counts = Object.entries(sample.data?.counts || {}) as [SampleKind, number][];

  return (
    <details className="data-intake-dev mail-sample" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>复制脱敏样本（邮件认错了时用）</summary>
      <div className="data-intake-dev-body">
        <p className="field-hint">
          选一封认错的邮件，姓名、地址、电话、邮箱、订单号、运单号会换成编造的，格式不变，可以发给别人补识别规则。商品名和金额保留。
        </p>
        <form
          className="mail-sample-search"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(draft.trim());
          }}
        >
          <input type="search" aria-label="找邮件" placeholder="按标题或发件人找" value={draft} onChange={(e) => setDraft(e.target.value)} />
          <button type="submit" className="btn-secondary btn-sm">
            查找
          </button>
        </form>
        {mails.error ? <p className="form-msg form-msg-error">{(mails.error as Error).message}</p> : null}
        {mails.data && !mails.data.length ? <p className="field-hint">{q ? "没有找到。" : "还没有收过邮件。"}</p> : null}
        {mails.data?.length ? (
          <ul className="mail-sample-list" aria-label="最近的邮件">
            {mails.data.map((m) => (
              <li key={m.id}>
                <button type="button" aria-pressed={picked === m.id} onClick={() => {
                    setPicked(m.id);
                    setCopied("");
                  }}>
                  <time>{day(m.receivedAt)}</time>
                  <span>{m.subject || "（没有标题）"}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {sample.error ? <p className="form-msg form-msg-error">{(sample.error as Error).message}</p> : null}
        {sample.data ? (
          <>
            <p className="field-hint">
              {counts.length ? `换掉了：${counts.map(([k, n]) => `${SAMPLE_KIND_LABEL[k]} ${n} 处`).join("、")}。` : "没有找到要换的内容。"}
              {sample.data.cut ? "邮件太长，只取了前面一部分。" : ""}
            </p>
            <pre className="mail-sample-text" tabIndex={0} aria-label="脱敏后的邮件">
              {sample.data.text}
            </pre>
            <p className="mail-sample-check">复制前先看一遍。还有自己的名字、地址，填在下面再换一次：</p>
            <form
              className="mail-sample-search"
              onSubmit={(e) => {
                e.preventDefault();
                setExtra(
                  extraDraft
                    .split(/[\n,，、;；]+/)
                    .map((x) => x.trim())
                    .filter(Boolean),
                );
              }}
            >
              <input aria-label="还要换掉的词" placeholder="还要换掉的词，用逗号分开" value={extraDraft} onChange={(e) => setExtraDraft(e.target.value)} />
              <button type="submit" className="btn-secondary btn-sm">
                再换一次
              </button>
            </form>
            <button
              type="button"
              className="btn-primary btn-sm"
              onClick={() =>
                void navigator.clipboard.writeText(sample.data.text).then(
                  () => setCopied("已复制"),
                  () => setCopied("浏览器不让复制，选中上面的文字按 Ctrl+C"),
                )
              }
            >
              复制样本
            </button>
            {copied ? (
              <span className="field-hint" role="status">
                {" "}
                {copied}
              </span>
            ) : null}
          </>
        ) : null}
      </div>
    </details>
  );
}
