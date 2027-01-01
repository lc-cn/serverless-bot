// 把 shot 是 true 的题目画成手机截图。用法：node scripts/notice-exam/shots.mjs 题目.json 图片目录（要有 playwright 和中文字体）
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const [file, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const questions = JSON.parse(readFileSync(file, 'utf8')).filter((q) => q.shot);
const safe = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 300 }, deviceScaleFactor: 2 });
for (const [i, q] of questions.entries()) {
  const dark = i % 4 === 3;
  await page.setContent(`<body style="margin:0;padding:16px 12px;background:${dark ? '#111' : '#ededed'};font:16px/1.5 'Noto Sans CJK SC','Noto Sans SC',sans-serif"><div style="display:flex;gap:8px"><div style="width:40px;height:40px;border-radius:6px;background:#8aa;flex:none"></div><div style="background:${dark ? '#2c2c2c' : '#fff'};color:${dark ? '#ddd' : '#111'};padding:10px 12px;border-radius:6px;white-space:pre-wrap;word-break:break-word">${safe(q.text)}</div></div></body>`);
  await page.screenshot({ path: `${out}/${q.id}.png`, fullPage: true });
}
await browser.close();
console.log(`画了 ${questions.length} 张`);
