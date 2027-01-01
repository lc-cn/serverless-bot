import { expect, it } from 'vitest';
import { joinEntries } from '@/lib/assistant/notes/join';
import type { Entry } from '@/lib/assistant/notes/list';
import { readOutput } from '@/lib/assistant/notes/prompt';
import { zonedTime } from '@/lib/shared/schedule-time';

const on = (what: string, day: string | null, more: Partial<Entry> = {}): Entry => ({ what, kind: 'by', day, time: null, ...more });

it('一遍漏了的从另一遍补上，两遍都有的只列一次', () => {
  const one = [on('交回执', '2027-01-06'), on('交餐费480元', '2027-01-08')];
  const two = [on('把回执交给班长', '2027-01-06'), on('参加家长会', '2027-01-09', { kind: 'at' })];
  expect(joinEntries(one, two).map((e) => [e.what, e.day])).toEqual([['把回执交给班长', '2027-01-06'], ['交餐费480元', '2027-01-08'], ['参加家长会', '2027-01-09']]);
  expect(joinEntries([], two)).toEqual(two);
});

it('同一件事两遍说的日子不同就问他；名字只是像的是两件', () => {
  expect(joinEntries([on('打流感疫苗', '2027-10-25')], [on('打流感疫苗', '2027-10-29')])).toEqual([on('打流感疫苗', null, { ask: { words: '', days: ['2027-10-25', '2027-10-29'] } })]);
  const both = [on('第一次彩排', '2027-01-06'), on('第二次彩排', '2027-01-08')];
  expect(joinEntries(both, [both[1]])).toEqual(both);
  // 一遍拿不准、一遍很肯定：还是问
  const unsure = on('交表', null, { ask: { words: '下周五', days: ['2027-01-08', '2027-01-15'] } });
  expect(joinEntries([unsure], [on('交表', '2027-01-15')])[0]).toMatchObject({ day: null, ask: unsure.ask });
});

it('一遍不是 JSON 就用另一遍；都没列“年后”的事也提一句', () => {
  const notice = (source: string) => ({ source, images: [], own: '', sentAt: null, zone: 'Asia/Shanghai', now: zonedTime('2027-01-04', '12:00', 'Asia/Shanghai')!, zh: true });
  const good = JSON.stringify({ items: [{ what: '带彩笔', kind: 'by', day: '2027-01-06', words: '1月6日' }] });
  expect(readOutput(['坏了', good], notice('1月6日带彩笔'))!.list.entries).toHaveLength(1);
  expect(readOutput(['坏了', '也坏了'], notice('1月6日带彩笔'))).toBeNull();
  expect(readOutput(['{"items":[]}', '{"items":[]}'], notice('菜谱不急，年后还我就行'))!.list).toMatchObject({ entries: [], more: ['年后'] });
});

it('拿不准是不是同一件时都留下，日子、钟点和提醒也不丢', () => {
  const whats = (a: Entry[], b: Entry[]) => joinEntries(a, b).map((e) => e.what).sort();
  const d = '2027-01-06';
  expect(whats([on('交数学作业', d)], [on('参加家长会', d)])).toHaveLength(2);
  expect(whats([on('参加家长会', d)], [on('参加运动会', d)])).toHaveLength(2);
  expect(whats([on('交回执', d), on('带彩笔', d)], [on('交回执', d), on('参加家长会', d)])).toHaveLength(3);
  expect(whats([on('Submit form A', d)], [on('Submit form B', '2027-01-20')])).toHaveLength(2);
  const vague = on('参加第二次彩排', null, { ask: { words: '节前', days: [] } });
  expect(whats([on('参加第一次彩排', d)], [on('参加第一次彩排', d), vague])).toContain('参加第二次彩排');
  expect(whats([on('参加第一次彩排', d)], [vague])).toHaveLength(2);
  expect(joinEntries([on('交报名表给班主任', d)], [on('交报名表', d, { time: '15:00' })])).toEqual([on('交报名表给班主任', d, { time: '15:00' })]);
  expect(joinEntries([on('交表', null, { ask: { words: '', days: [d] } })], [on('交表', '2027-01-08')])[0].ask?.days).toEqual([d, '2027-01-08']);
  expect(joinEntries([on('交表格', d, { remind: '2027-01-05 20:00' })], [on('交表格', '2027-01-08')])[0]).toMatchObject({ remind: '2027-01-05 20:00', remindFor: d });
});

it('数字写法不同、一遍中文一遍英文的，还是同一件', () => {
  const d = '2027-01-06';
  const same = (a: string, b: string, more: Partial<Entry> = {}) => expect(joinEntries([on(a, d, more)], [on(b, d, more)])).toHaveLength(1);
  same('还信用卡1,230.15元', '还信用卡1230.15元');
  same('早会，每人说3分钟', '早会，每人说三分钟');
  same('打印四级准考证', '打印四六级准考证');
  same('参加期中考试2（B厅）', 'Midterm 2 in Hall B', { time: '10:00' });
  expect(joinEntries([on('第一次彩排', d)], [on('第二次彩排', d)])).toHaveLength(2);
});
