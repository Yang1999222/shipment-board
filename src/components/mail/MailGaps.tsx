/** 没拉过的日子（v3.15.0）：每个邮箱哪几天没读过，点了才去补。说不准的照实写「不确定」。 */
import { useState } from "react";
import type { MailCoverage } from "../../../shared/contracts/mailInbox.ts";
import { coverageLines, coverageText, type CoverageLine } from "../../lib/mailInboxView.ts";
import type { MailPull } from "../../lib/useMailPull.ts";

const FIRST = 3;
type Box = MailCoverage["mailboxes"][number];

export function MailGaps({ boxes, mail }: { boxes: readonly Box[]; mail: Pick<MailPull, "busy" | "pull"> }) {
  /** 正在补哪一段 */
  const [now, setNow] = useState("");
  const all = coverageText(boxes);
  if (all) return <p className="field-hint">{all}</p>;
  const open = boxes.filter((b) => b.gaps.length || b.unsure.length);
  if (!open.length) return null;
  const pull = async (box: Box, line: CoverageLine) => {
    setNow(`${box.id} ${line.range.from}`);
    // 整天整天地读，已读未读都要；超过 90 天的早就拆好了
    await mail.pull({ windows: line.windows, use: { preset: "custom", window: null, unreadOnly: false, mailboxId: box.id } });
    setNow("");
  };
  return (
    <section className="trade-panel mail-gaps" aria-labelledby="mail-gaps-title">
      <h2 id="mail-gaps-title">没拉过的日子</h2>
      {open.map((b) => <BoxGaps key={b.id} box={b} now={now} busy={mail.busy} onPull={(line) => void pull(b, line)} />)}
    </section>
  );
}

function BoxGaps({ box, now, busy, onPull }: { box: Box; now: string; busy: boolean; onPull: (line: CoverageLine) => void }) {
  const [every, setEvery] = useState(false);
  const lines = coverageLines(box);
  return (
    <div>
      <h3>{box.label}</h3>
      <ul>
        {(every ? lines : lines.slice(0, FIRST)).map((l) => (
          <li key={l.range.from}>
            <span>{l.text}</span>
            <button type="button" className="btn-secondary btn-sm" disabled={busy} aria-label={`补拉这几天：${box.label}，${l.text}`} onClick={() => onPull(l)}>{now === `${box.id} ${l.range.from}` ? "补拉中…" : l.range.days > 1 ? "补拉这几天" : "补拉这一天"}</button>
          </li>
        ))}
      </ul>
      {lines.length > FIRST ? <button type="button" className="od-link" aria-expanded={every} onClick={() => setEvery((v) => !v)}>{every ? "收起" : `还有 ${lines.length - FIRST} 段`}</button> : null}
    </div>
  );
}
