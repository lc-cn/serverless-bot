/** 在浏览器里把文件和网页变成资料文字，不占用服务器内存 */

/** 本模块不在顶层引入 pdfjs 和 mammoth，用到时才下载 */
export type ImportError = 'tooLarge' | 'unsupported' | 'unreadable' | 'empty';

export class DocumentImportError extends Error {
  constructor(readonly code: ImportError) {
    super(code);
  }
}

export type ImportedDocument = { name: string; content: string };

export const IMPORT_ACCEPT = '.pdf,.docx,.txt,.md,.markdown,.csv,.html,.htm,text/plain';
const MAX_FILE_BYTES = 20 * 1024 * 1024;

const SKIP = 'script,style,noscript,template,iframe,svg,canvas,nav,footer,aside,button,input,select,textarea,dialog,[hidden],[aria-hidden="true"]';
const BLOCK = /^(ADDRESS|ARTICLE|BLOCKQUOTE|DD|DETAILS|DIV|DL|DT|FIGCAPTION|FIGURE|HEADER|HR|LI|MAIN|OL|P|PRE|SECTION|SUMMARY|TABLE|TR|UL)$/;

/** 换行和空一行的位置，最后由 breakLines 合并，免得表格每行之间都空一行 */
const LINE = '\u0001';
const GAP = '\u0002';

function breakLines(text: string): string {
  return text.replace(/[ \n\u0001\u0002]+/g, (gap) => (gap.includes(GAP) ? '\n\n' : gap.includes(LINE) ? '\n' : gap));
}

/** 一行内的文字：去掉其中的换行 */
const inline = (text: string) => text.replace(/[\s\u0001\u0002]+/g, ' ').trim();

function render(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/[\s\u0001\u0002]+/g, ' ');
  if (!(node instanceof Element)) return '';
  const tag = node.tagName.toUpperCase();
  if (tag === 'BR') return '\n';
  const inner = () => Array.from(node.childNodes, render).join('');
  if (/^H[1-6]$/.test(tag)) {
    const title = inline(inner());
    return title && `${GAP}${'#'.repeat(Number(tag[1]))} ${title}${LINE}`;
  }
  // 表格一行写成一行，价格表才对得上
  if (tag === 'TR') {
    // 只用来排版的表格按普通段落处理
    const filled = Array.from(node.children).filter((c) => c.textContent?.trim());
    if (filled.length === 1 || node.querySelector('h1,h2,h3,h4,h5,h6,ul,ol,table')) {
      return filled.map((c) => `${GAP}${render(c)}${GAP}`).join('');
    }
    const cells = Array.from(node.children, (c) => inline(render(c)));
    return cells.some(Boolean) ? `${LINE}${cells.join(' | ')}${LINE}` : '';
  }
  if (tag === 'LI') return `${LINE}- ${inner().replace(/^[\s\u0001\u0002]+/, '')}${LINE}`;
  if (tag === 'P') return `${GAP}${inner()}${GAP}`;
  return BLOCK.test(tag) ? `${LINE}${inner()}${LINE}` : inner();
}

function tidy(text: string): string {
  return text
    .replace(/\0/g, '')
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 去掉菜单、页脚等，标题写成 Markdown；有正文区域时只取正文 */
export function htmlToDocument(html: string): ImportedDocument {
  // 这样解析出来的文档不会运行脚本，也不会加载图片
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const name = (doc.title || doc.querySelector('h1')?.textContent || '').replace(/\s+/g, ' ').trim();
  doc.querySelectorAll(SKIP).forEach((e) => e.remove());
  const body = tidy(breakLines(render(doc.body)));
  const candidates = [doc.querySelector('main,[role="main"]'), ...doc.querySelectorAll('article')]
    .filter((e) => e !== null)
    .map((e) => tidy(breakLines(render(e))));
  // 正文区域太短时多半只是列表里的一张卡片
  const main = candidates.sort((a, b) => b.length - a.length)[0] ?? '';
  return { name, content: main.length >= 200 && main.length >= body.length / 3 ? main : body };
}

/** Windows 上存的中文文本常常是 GBK */
function decodeText(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

async function readPdf(bytes: ArrayBuffer, maxChars: number): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString();
  const task = pdfjs.getDocument({ data: bytes, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true });
  try {
    const pdf = await task.promise;
    let text = '';
    // 超过上限就不用再读了，由调用方提示太长
    for (let i = 1; i <= pdf.numPages && text.length <= maxChars; i++) {
      const page = await pdf.getPage(i);
      const { items } = await page.getTextContent();
      text += items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('') + '\n\n';
      page.cleanup();
    }
    return text;
  } finally {
    await task.destroy();
  }
}

async function readDocx(bytes: ArrayBuffer): Promise<string> {
  const mammoth = await import('mammoth');
  const { value } = await mammoth.convertToHtml(
    { arrayBuffer: bytes },
    { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) },
  );
  return htmlToDocument(value).content;
}

/** 读取一个文件。读不了时抛 DocumentImportError */
export async function importFile(file: File, maxChars: number): Promise<ImportedDocument> {
  if (file.size > MAX_FILE_BYTES) throw new DocumentImportError('tooLarge');
  const ext = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() ?? '';
  let content: string;
  if (['doc', 'xls', 'xlsx', 'ppt', 'pptx', 'rtf', 'wps'].includes(ext)) throw new DocumentImportError('unsupported');
  try {
    const bytes = await file.arrayBuffer();
    if (ext === 'pdf') content = await readPdf(bytes, maxChars);
    else if (ext === 'docx') content = await readDocx(bytes);
    else content = decodeText(bytes);
  } catch (e) {
    console.warn('[import-document]', e);
    throw new DocumentImportError('unreadable');
  }
  if (ext === 'html' || ext === 'htm') content = htmlToDocument(content).content;
  else if (ext !== 'pdf' && ext !== 'docx' && content.includes('\0')) throw new DocumentImportError('unsupported');
  content = tidy(content);
  // 扫描的 PDF 只有图片
  if (!content) throw new DocumentImportError('empty');
  if (content.length > maxChars) throw new DocumentImportError('tooLarge');
  return { name: file.name.replace(/\.[^.]+$/, '').slice(0, 100), content };
}
