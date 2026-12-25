/** 去掉标题的 # 和加粗的 **；有代码时不动 */
export const withoutMarks = (text: string) =>
  text.includes('```') ? text : text.replace(/^#{1,6}[ \t]+/gm, '').replace(/\*\*([^*\n]+)\*\*/g, '$1');
