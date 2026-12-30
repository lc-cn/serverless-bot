import { EMBEDDED_DOCS } from '@/generated/embedded-files';
import type { LegalPage } from './legal-pages';

/** 联系方式由管理员填写，只当文字显示，不解析成 Markdown */
const plain = (text: string) => text.replace(/[\\`*_{}[\]()<>#+!|~&]/g, '\\$&');

export function loadLegal(page: LegalPage, locale: string, { contact, graceDays }: { contact: string; graceDays: number }): string {
  return EMBEDDED_DOCS[`legal/${locale}/${page}.md`].replace('{contact}', () => plain(contact)).replace('{graceDays}', String(graceDays));
}
