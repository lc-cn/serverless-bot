import { expect, it } from 'vitest';
import { inlineLimits } from './db-mysql';

it('MySQL 8 不收 LIMIT 后面的数字参数，写进语句里；别的参数不动', () => {
  expect(inlineLimits('SELECT * FROM t WHERE a = ? AND b = \'?\' ORDER BY c LIMIT ?', ['x', 5])).toEqual({ sql: "SELECT * FROM t WHERE a = ? AND b = '?' ORDER BY c LIMIT 5", args: ['x'] });
  expect(inlineLimits('SELECT 1 LIMIT ? OFFSET ?', [5, 10])).toEqual({ sql: 'SELECT 1 LIMIT 5 OFFSET 10', args: [] });
  // 不是数字的不能写进去
  expect(inlineLimits('SELECT 1 LIMIT ?', ['1; DROP TABLE t'])).toEqual({ sql: 'SELECT 1 LIMIT ?', args: ['1; DROP TABLE t'] });
});
