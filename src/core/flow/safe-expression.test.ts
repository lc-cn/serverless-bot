import { describe, expect, it } from 'vitest';
import { evaluateSafeExpression as run } from './safe-expression';

const data = {
  n: 5,
  text: 'hello world',
  list: [3, 1, 2],
  users: [{ name: 'a', age: 1 }, { name: 'b', age: 2 }],
  nested: { deep: { value: 'x' } },
  nothing: null,
  method: () => 'called',
  holder: { method: () => 'called' },
};

it.each([
  '/^(a+)+$/.test("a".repeat(30000) + "!")',
  '("a".repeat(30000) + "!").match("^(a+)+$")',
  '("a".repeat(30000) + "!").replace(/(a|a)*$/g, "")',
  'big.map(x => big == 1)',
  'big.map(x => -big)',
  'big.map(x => `${big}`)',
  'big.map(x => JSON.stringify(big).length)',
  'big.map(x => big.indexOf("x"))',
])('很快结束，不会占满 CPU：%s', (source) => {
  const start = Date.now();
  try {
    run(source, { big: Array.from({ length: 5_000 }, (_, i) => `item ${i}`) });
  } catch {
    // 超出上限时报错也可以
  }
  expect(Date.now() - start).toBeLessThan(2_000);
});

describe('表达式：支持的写法', () => {
  it.each([
    ['1 + 2 * 3', 7],
    ['n > 3 && n < 10', true],
    ['n >= 5 ? "big" : "small"', 'big'],
    ['nested.deep.value', 'x'],
    ['nested["deep"]["value"]', 'x'],
    ['nothing?.a.b.c', undefined],
    ['nested.missing?.toUpperCase()', undefined],
    ['nothing ?? "default"', 'default'],
    ['text.toUpperCase().slice(0, 5)', 'HELLO'],
    ['text.length', 11],
    ['`n=${n}`', 'n=5'],
    ['/^hel+o/.test(text)', true],
    ['text.replace(/o/g, "0")', 'hell0 w0rld'],
    ['text.match(/w(or)/)[1]', 'or'],
    ['users.map(u => u.name).join(",")', 'a,b'],
    ['users.filter(u => u.age > 1).length', 1],
    ['list.reduce((sum, x) => sum + x, 0)', 6],
    ['["1", "", "2"].filter(Boolean).map(Number)[1]', 2],
    ['Math.max(...list)', 3],
    ['JSON.parse("{\\"a\\":[1]}").a[0]', 1],
    ['JSON.stringify({ a: n, ...nested })', '{"a":5,"deep":{"value":"x"}}'],
    ['Object.keys(nested).length', 1],
    ['new Date(0).toISOString()', '1970-01-01T00:00:00.000Z'],
    ['typeof missing', 'undefined'],
    ['String(n) + parseInt("7px")', '57'],
    ['(3.14159).toFixed(2)', '3.14'],
    ['encodeURIComponent("a b")', 'a%20b'],
  ])('%s', (source, expected) => {
    expect(run(source, data)).toEqual(expected);
  });

  it('排序不改动原来的变量', () => {
    expect(run('list.sort((a, b) => a - b)', data)).toEqual([1, 2, 3]);
    expect(data.list).toEqual([3, 1, 2]);
  });
});

describe('表达式：拒绝的写法', () => {
  it.each([
    'process',
    'globalThis',
    'require',
    'this',
    'eval',
    'Function',
    'Object.getPrototypeOf',
    'import("x")',
    'n = 1',
    'n++',
    'delete nested.deep',
    '1; 2',
    '1); (2',
    '(function () { return 1 })()',
    '() => { return 1 }',
    'new Array(5)',
    'method()',
    'holder.method()',
    'text.anchor("x")',
    'String',
    'x => x',
  ])('%s', (source) => {
    let result: unknown;
    try {
      result = run(source, data);
    } catch {
      return;
    }
    expect(result).toBeUndefined();
  });

  it.each(['constructor', '__proto__', 'prototype'])('任何值上都读不到 %s', (key) => {
    for (const target of ['text', 'n', 'list', 'nested', 'Math', 'String', '(x => x)']) {
      expect(run(`${target}.${key}`, data)).toBeUndefined();
      expect(run(`${target}["${key}"]`, data)).toBeUndefined();
    }
  });

  it('继承来的属性不算数据', () => {
    const child = Object.create({ inherited: 'secret' }) as Record<string, unknown>;
    expect(run('child.inherited', { child })).toBeUndefined();
    expect(run('typeof hasOwnProperty', {})).toBe('undefined');
  });
});

describe('表达式：资源上限', () => {
  it.each([
    '"x".repeat(1e9)',
    '"x".padStart(1e9)',
    '"x".repeat(1e6).split("")',
    '"x".repeat(9e5).replaceAll("", "y".repeat(9e5))',
    `${'[0].flatMap(() => '.repeat(1)}[${'[1,2,3,4,5,6,7,8,9,0],'.repeat(20)}])`.concat(
      '.flatMap(a => [a,a,a,a,a,a,a,a,a,a]).flatMap(a => [a,a,a,a,a,a,a,a,a,a]).flatMap(a => [a,a,a,a,a,a,a,a,a,a]).flatMap(a => [a,a,a,a,a,a,a,a,a,a]).flatMap(a => [a,a,a,a,a,a,a,a,a,a])'
    ),
    // 同一个数组反复嵌套，展开后会指数增长
    '[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0].reduce(a => [a, a], [1]).flat(Infinity)',
    '(f => f(f))(f => f(f))',
    // 回调的返回值由原生方法在内部展开
    '"a".repeat(14000).split("").flatMap((x, i, a) => a).length',
    '"a".repeat(5000).replaceAll("a", () => "b".repeat(9e5)).length',
    '"a".repeat(3000).split("").sort(() => "b".repeat(9e5)).length',
    // 同一个表达式里的正则共用执行量
    '"a".repeat(20000).replace(/a*b|a/g, "")',
    '"a".repeat(3000).split("").map(() => /(((a?){10}){10}){10}[bc]/.test("a".repeat(9000)))',
    `${'('.repeat(9000)}1${')'.repeat(9000)}`,
  ])('第 %# 条在限额内失败', (source) => {
    const start = Date.now();
    expect(() => run(source, data)).toThrow();
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('常见的长文本处理不会触发上限', () => {
    const lines = '第 1 行\n'.repeat(500);
    expect(run('lines.split(/\\n/).filter(l => /\\d+/.test(l)).length', { lines })).toBe(500);
    expect(run('lines.replace(/\\s+/g, " ").match(/\\d+/g).length', { lines })).toBe(500);
    expect(run('lines.split("\\n").flatMap(l => l.split(" ")).length', { lines })).toBe(1501);
  });
});
