/** 编号里能念出来的末四位；下划线这类符号夹在里面看着像乱码 */
export function tailOf(id: string): string {
  return id.replace(/[^\p{L}\p{N}]/gu, '').slice(-4) || id.slice(-4);
}
