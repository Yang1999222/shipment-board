/**
 * v3.9 提到一封信的地方都放这个：「看原信」在看板里打开，「去邮箱找」到邮箱网页版里找。
 * 信用 useMailRefs（src/lib/mailRefs.ts）查。没有信就什么都不显示。
 */
import { useState } from "react";
import type { MailRef } from "../../shared/contracts/mailRef.ts";
import { boxLinks, type BoxLink } from "../../shared/domain/mailLinks.ts";
import { hideLinks } from "../../shared/domain/needsAction.ts";
import { copyNow } from "../lib/copyNow.ts";
import { SourceOriginalPanel } from "./SourceOriginalPanel.tsx";

export function MailLinks({ mail, read = true }: {
  mail: MailRef | null | undefined;
  /** false = 已经在看原信了，只给「去邮箱找」 */
  read?: boolean;
}) {
  const [reading, setReading] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  if (!mail) return null;
  const boxes = boxLinks(mail);
  const about = hideLinks(mail.subject) || "没有标题的信";
  // 拿去搜的标题：里面有网址的，只取网址以外最长的那一段
  const find = hideLinks(mail.subject).split("（网址）").map((s) => s.trim()).sort((x, y) => y.length - x.length)[0]!;
  const go = (box: BoxLink) => {
    const label = box.direct ? `在 ${box.name} 打开` : find ? `复制标题，去 ${box.name}找` : `去 ${box.name}找`;
    return (
      <a
        key={box.id}
        className="mail-link"
        href={box.url}
        target="_blank"
        rel="noreferrer noopener"
        aria-label={`${label}：${about}`}
        // 先复制再跳：新标签页一打开，这一页就复制不了了
        onClick={() => setCopied(box.direct || !find ? null : copyNow(find))}
      >
        {label}
      </a>
    );
  };
  return (
    <span className="mail-links" onClick={(e) => e.stopPropagation()}>
      {!read ? null : mail.hasText ? <button type="button" className="mail-link" data-main onClick={() => setReading(true)} aria-label={`看原信：${about}`}>看原信</button> : <small>这封信没存原文</small>}
      {boxes.length > 1 ? <button type="button" className="mail-link" aria-expanded={choosing} onClick={() => setChoosing((v) => !v)}>去邮箱找</button> : null}
      {boxes.length === 1 || choosing ? boxes.map(go) : null}
      {boxes.length > 1 && choosing ? <small>看板没记下是哪个邮箱收的，挑一个</small> : null}
      {copied === null ? null : copied ? (
        <small role="status">标题已复制，粘到邮箱的搜索框</small>
      ) : (
        <label className="mail-link-copy">没复制成，自己选中复制：<input readOnly value={find} onFocus={(e) => e.currentTarget.select()} /></label>
      )}
      {reading ? <SourceOriginalPanel mail={mail} onClose={() => setReading(false)} /> : null}
    </span>
  );
}
