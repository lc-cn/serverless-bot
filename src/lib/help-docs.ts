import { EMBEDDED_DOCS } from '@/generated/embedded-files';

const SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

/** 使用帮助，按阅读顺序 */
export const HELP = ['getting-started', 'replies', 'daily-use', 'groups', 'assistant', 'faq'] as const;

export function loadDoc(segments: string[], locale: string): string | null {
  if (!segments.length || !segments.every((s) => SEGMENT_RE.test(s))) return null;
  // 条款要填好联系方式才能看，走各自的页面
  if (segments[0] === 'legal') return null;
  // 使用帮助每种语言一份
  const slug = (segments[0] === 'help' ? ['help', locale, ...segments.slice(1)] : segments).join('/');
  for (const candidate of [slug, `${slug}/README`]) {
    const file = `${candidate}.md`;
    if (Object.hasOwn(EMBEDDED_DOCS, file)) return EMBEDDED_DOCS[file];
  }
  return null;
}
