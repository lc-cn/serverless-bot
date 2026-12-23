import { describe, expect, it } from 'vitest';
import { SafeRegex } from './safe-regex';

describe('SafeRegex', () => {
  const text = '订单 A12, B345 和 c6';
  it.each<[string, string]>([
    ['([A-Z])(\\d+)', ''],
    ['([a-z])(\\d+)', 'gi'],
    ['(?<letter>[A-Z])(?<num>\\d+)', 'g'],
    ['\\s*,?\\s+', 'g'],
    ['x*', 'g'],
    ['(没有)|A', 'g'],
    ['不存在', 'g'],
    ['[\\u4e00-\\u9fa5]+', 'g'],
  ])('与 JS 正则结果一致：/%s/%s', (source, flags) => {
    const js = new RegExp(source, flags);
    const safe = new SafeRegex(source, flags) as unknown as RegExp;
    expect([...(text.match(safe) ?? [])]).toEqual([...(text.match(js) ?? [])]);
    expect(text.search(safe)).toBe(text.search(js));
    expect(text.split(safe)).toEqual(text.split(js));
    expect(''.split(safe)).toEqual(''.split(js));
    for (const to of ["[$1|$&|$`|$'|$$|$2|$9|$<num>]", '-']) {
      expect(text.replace(safe, to)).toBe(text.replace(js, to));
    }
    const fn = (...args: unknown[]) => JSON.stringify(args);
    expect(text.replace(safe, fn)).toBe(text.replace(js, fn));
  });

  it('恶意写法也在线性时间内完成', () => {
    const start = Date.now();
    expect(new SafeRegex('^(a+)+$').test('a'.repeat(5_000) + '!')).toBe(false);
    expect(Date.now() - start).toBeLessThan(1_000);
  });

  it('拒绝不支持的写法', () => {
    expect(() => new SafeRegex('a(?=b)')).toThrow();
    expect(() => new SafeRegex('(a)\\1')).toThrow();
    expect(() => new SafeRegex('a', 'y')).toThrow('不支持的正则标志');
    expect(() => new SafeRegex('a'.repeat(1_001))).toThrow('过长');
  });

  it('执行量有上限，常见写法处理长文本不受影响', () => {
    expect(() => [...new SafeRegex('a*b|a').matchAll('a'.repeat(20_000))]).toThrow('执行量');
    expect(() => new SafeRegex('(((a?){10}){10}){10}[bc]').test('a'.repeat(100_000))).toThrow('执行量');
    expect(() => new SafeRegex('(a{1000})'.repeat(20))).toThrow('过大');
    const lines = '第 1 行\n'.repeat(10_000);
    expect(lines.split(new SafeRegex('\\n') as unknown as RegExp)).toHaveLength(10_001);
    expect(lines.replace(new SafeRegex('\\s+', 'g') as unknown as RegExp, '')).toHaveLength(30_000);
    expect(lines.match(new SafeRegex('[^\\n]+', 'g') as unknown as RegExp)).toHaveLength(10_000);
  });
});
