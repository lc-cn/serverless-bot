import { describe, expect, it } from 'vitest';
import { evaluateSafeExpression as run } from './expression';

const vars = {
  event: { rawContent: '天气 上海 明天', sender: { userId: 'u1', role: 'admin' } },
  items: [{ id: 1, n: 5 }, { id: 2, n: 9 }],
  n: 3,
  empty: null,
};

describe('evaluateSafeExpression', () => {
  it.each([
    ['n * 2 + 1', 7],
    ["n > 2 ? '通过' : '未通过'", '通过'],
    ["event.rawContent.split(' ')[1]", '上海'],
    ["event.sender.role === 'admin' && n >= 3", true],
    ['items.map(x => x.n).join("/")', '5/9'],
    ['items.filter((x) => x.n > 5).length', 1],
    ['items.reduce((sum, x) => sum + x.n, 0)', 14],
    ['Math.max(1, n, 2)', 3],
    ['parseInt("42px", 10)', 42],
    ['JSON.stringify({ a: [1, ...[2]], n })', '{"a":[1,2],"n":3}'],
    ["Object.keys(event).join(',')", 'rawContent,sender'],
    ['`${n}!`', '3!'],
    ['empty?.a.b', undefined],
    ['empty ?? "默认"', '默认'],
    ['typeof missing', 'undefined'],
    ["event.rawContent.replace(/\\s+/g, '-')", '天气-上海-明天'],
    ["/上海/.test(event.rawContent)", true],
    ['new Date(0).toISOString()', '1970-01-01T00:00:00.000Z'],
    ['encodeURIComponent("a b")', 'a%20b'],
    ['Number.isInteger(n)', true],
  ])('%s', (source, expected) => {
    expect(run(source, vars)).toEqual(expected);
  });

  it.each([
    'process.env',
    'globalThis',
    'fetch("https://example.com")',
    'n.constructor.constructor("return 1")()',
    '"".constructor',
    '[]["constructor"]("x").length',
    'items.map(Math.max)',
    '(() => 1).constructor("return 1")()',
    'Object.getPrototypeOf(n)',
    'Math["constructor"]("return 1")()',
    'items.push(1)',
    'event.sender.role = "owner"',
    'n++',
    'this',
    'import("node:fs")',
    '(() => { return 1 })()',
    'n; n',
    '"a".repeat(1e9)',
    'new Function("return 1")()',
  ])('拒绝或读不到：%s', (source) => {
    let value: unknown;
    try {
      value = run(source, vars);
    } catch {
      return;
    }
    expect(value).toBeUndefined();
  });

  it('变量优先于同名全局', () => {
    expect(run('Math.x', { Math: { x: 1 } })).toBe(1);
  });

  it('限制计算量', () => {
    const big = Array.from({ length: 1000 }, (_, i) => i);
    expect(() => run('big.map(a => big.map(b => a * b))', { big })).toThrow('计算量过大');
  });
});
