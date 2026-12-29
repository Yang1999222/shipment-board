/** v3.14.0 一条轨迹的中文，写在原文下面。已经是中文的、拿不准的什么都不显示。 */
import { trackZh } from "../domain/trackWords.ts";

export function TrackZh({ text }: { text: string | null | undefined }) {
  const zh = trackZh(text);
  return zh ? <span className="track-zh">{zh}</span> : null;
}
