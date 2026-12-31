/** 列表和详情左右并排、上下叠着（1000px 以下）时，说法不一样的一句话。 */
export function BySide({ side, stacked }: { side: string; stacked: string }) {
  return (
    <>
      <span className="say-side">{side}</span>
      <span className="say-stacked">{stacked}</span>
    </>
  );
}
