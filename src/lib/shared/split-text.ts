/** 按平台的单条长度上限拆分文字，优先在换行处断开，不拆开表情等双码元字符 */
export function splitText(
  text: string,
  max: number,
  sizeOf: (s: string) => number = (s) => s.length,
): string[] {
  const out: string[] = [];
  let rest = text;
  while (sizeOf(rest) > max) {
    let end = 0;
    let size = 0;
    for (const ch of rest) {
      const next = size + sizeOf(ch);
      if (next > max) break;
      size = next;
      end += ch.length;
    }
    if (end === 0) end = String.fromCodePoint(rest.codePointAt(0)!).length;
    const newline = rest.lastIndexOf('\n', end - 1);
    const cut = newline > end / 2 ? newline + 1 : end;
    const part = rest.slice(0, cut).trimEnd();
    if (part) out.push(part);
    rest = rest.slice(cut);
  }
  if (rest.trim() || out.length === 0) out.push(rest);
  return out;
}

export const utf8Bytes = (s: string) => Buffer.byteLength(s, 'utf8');
