/** 有些中文 PDF 没有内嵌字符对照表，浏览器读取文字时要用到 pdfjs 自带的这些文件 */
import { cpSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
cpSync(join(source, 'cmaps'), join(root, 'public/pdfjs/cmaps'), { recursive: true });
