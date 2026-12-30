import { EMBEDDED_DOCS } from '@/generated/embedded-files';
import type { LegalPage } from './legal-pages';

/** 联系方式由管理员填写，除了网址都只当文字显示，不解析成 Markdown */
const escape = (text: string) => text.replace(/[\\`*_{}[\]()<>#+!|~&]/g, '\\$&');
/** 网址原样保留，会变成链接 */
const plain = (text: string) =>
  text
    .split(/(https?:\/\/[\w\-./?=&%#:@+~]+)/i)
    .map((part, i) => (i % 2 ? part : escape(part)))
    .join('');

export function loadLegal(page: LegalPage, locale: string, { contact, graceDays }: { contact: string; graceDays: number }): string {
  return EMBEDDED_DOCS[`legal/${locale}/${page}.md`].replace('{contact}', () => plain(contact)).replace('{graceDays}', String(graceDays));
}
