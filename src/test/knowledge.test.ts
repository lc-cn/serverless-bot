import { expect, it } from 'vitest';
import { pickPassages, splitDocument, tokenize } from '@/lib/bots/knowledge';

it('中文按相邻两个字、英文和数字按词切分', () => {
  expect(tokenize('退货要7天，Return OK')).toEqual(['退货', '货要', '7', '天', 'return', 'ok']);
  expect(tokenize('！？ ')).toEqual([]);
});

it('切块带上标题，长段落按句子切，不丢内容', () => {
  expect(splitDocument('# 售后\n七天可退\n# 发货\n当天发')).toEqual(['# 售后\n七天可退', '# 发货\n当天发']);
  // 带上各级标题，只有标题的一节也不丢
  expect(splitDocument('# 产品A\n## 价格\n99元\n# 产品B\n## 价格\n199元\n# 客服电话 400-123')).toEqual([
    '# 产品A\n## 价格\n99元',
    '# 产品B\n## 价格\n199元',
    '# 客服电话 400-123',
  ]);
  const english = 'Our standard warranty covers two years. '.repeat(40);
  const parts = splitDocument(`# Warranty\n${english}`);
  expect(parts.length).toBeGreaterThan(2);
  expect(parts.every((c) => /^# Warranty\nOur [\s\S]*years\.$/.test(c))).toBe(true);
  expect(splitDocument('😀'.repeat(400)).every((c) => c.isWellFormed())).toBe(true);
  const sentence = '这是一句不长不短的话，用来凑字数。';
  const long = sentence.repeat(100);
  const chunks = splitDocument(long);
  expect(chunks.join('')).toBe(long);
  expect(chunks.every((c) => c.length <= 520)).toBe(true);
  const noStops = 'a'.repeat(1300);
  expect(splitDocument(noStops).join('')).toBe(noStops);
});

it('资料少时全部给出，多时挑相关的，并且不超过上限', () => {
  expect(pickPassages([{ name: '价格', content: '99 元' }], '随便')).toBe('### 价格\n99 元');

  const filler = Array.from({ length: 200 }, (_, i) => `第 ${i} 条说明：这里写的是和问题没有关系的内容，介绍公司历史与团队文化的一段文字。`).join('\n\n');
  const documents = [
    { name: '公司介绍', content: filler },
    { name: '售后', content: `${filler}\n\n退款多久到账？\n三个工作日内原路退回。` },
  ];
  const picked = pickPassages(documents, '我的退款什么时候到账');
  expect(picked).toContain('三个工作日内原路退回');
  expect(picked.length).toBeLessThanOrEqual(6_000);
  const small = Array.from({ length: 100 }, (_, i) => ({ name: `${i}`.padEnd(99, '名'), content: '短内容'.repeat(10) }));
  expect(pickPassages(small, '内容').length).toBeLessThanOrEqual(6_000);
  // 没有相关内容时用开头补上
  expect(pickPassages(documents, 'zzz')).toContain('第 0 条说明');
});

it('最长的资料也能很快找完', () => {
  const content = '产品说明书的一段文字，包含参数和使用方法。'.repeat(9_500);
  const started = performance.now();
  pickPassages([{ name: '说明书', content }], '参数怎么设置');
  pickPassages([{ name: '小节', content: '# a\nb\n'.repeat(28_000) }], Array.from({ length: 2_000 }, (_, i) => `w${i}`).join(' '));
  expect(performance.now() - started).toBeLessThan(2_000);
});
