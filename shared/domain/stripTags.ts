/** 去掉 HTML 标签，每个换成一个空格。最后一个「>」后面不会再有完整的标签，不用往后找。 */
export function stripTags(html: string): string {
  const end = html.lastIndexOf(">") + 1;
  return html.slice(0, end).replace(/<[^>]+>/g, " ") + html.slice(end);
}
