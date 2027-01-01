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

it('考试里真列了两遍的：繁体和简体、题目里的日子和钟点、5万和50,000、没写钟点的英文', () => {
  const size = (a: Entry[], b: Entry[]) => joinEntries(a, b).length;
  const d = '2027-03-16';
  expect(size([on('帶牙刷、牙膏（潔牙教學）', d)], [on('明天带牙刷、牙膏（洁牙教学）', d)])).toBe(1);
  expect(size([on('晚上6点前去接走咪咪（它在掉毛，别穿黑色衣服）', d, { time: '18:00' })], [on('18:00前去接咪咪，别穿黑色衣服（它最近掉毛）', d, { time: '18:00' })])).toBe(1);
  const moved = (what: string) => on(what, null, { time: '14:00', ask: { words: '', days: [d, '2027-03-18'] } });
  expect(size([moved('项目启动会，地点不变，已从16日改到18日')], [moved('出席项目启动会，地点不变，改到18号下午2点')])).toBe(1);
  expect(size([on('到开户网点办理定期存款支取或转存，携带存单和身份证（50,000元）', d)], [on('携带存单和身份证到开户网点办理支取或转存（5万元定期存款）', d)])).toBe(1);
  expect(size([on('Chip in $10 for the gift', d), on('Farewell lunch', d, { time: '12:15' })], [on('凑份子买礼物，10美元', d), on('欢送午餐', d, { time: '12:15' })])).toBe(2);
});

it('不一样的事不会因此少掉', () => {
  const size = (a: Entry[], b: Entry[]) => joinEntries(a, b).length;
  const d = '2027-03-18';
  expect(size([on('交第18号表', d)], [on('交第19号表', d)])).toBe(2);
  expect(size([on('退16号的票', d)], [on('退17号的票', d)])).toBe(2);
  expect(size([on('参加2点的面试', d, { time: '14:00' })], [on('参加3点的面试', d, { time: '14:00' })])).toBe(2);
  expect(size([on('参加2点的面试', d, { time: '14:00' })], [on('参加3点的面试', d, { time: '15:00' })])).toBe(2);
  expect(size([on('参加2点的面试', d, { time: '14:00' })], [on('参加3点的面试', d)])).toBe(2);
  expect(size([on('退18号的票', d)], [on('退19号的票', '2027-03-19')])).toBe(2);
  expect(size([on('交回执', d)], [on('Pay the fee', d), on('Return the slip', d)])).toBe(3);
  // 一条顶了那边的两条：都留着，不让“参加联欢会”跟着不见
  expect(joinEntries([on('预备一份礼物作交换之用', d), on('穿红色或绿色便服回校，参加圣诞联欢会', d)], [on('帶不超過三十元禮物參加聖誕交換，穿紅或綠色便服回校', d)]).map((e) => e.what).join()).toContain('联欢会');
  // 两遍都是中文，只是有一件的名字是英文；没写日子的；钟点不同的；另一件写着第几组
  const t = '2027-03-25';
  expect(size([on('交实验报告', d), on('小组会议', t)], [on('Quiz 2', d), on('小组会议', t)])).toBe(3);
  expect(size([on('Email 王老师 the form', d), on('Trip', t)], [on('Return the library book', d), on('Trip', t)])).toBe(3);
  expect(size([on('清空冰箱', null)], [on('Return the parking pass', null)])).toBe(2);
  expect(size([on('3月18日期末考试，教学楼', d, { time: '09:00' })], [on('期末考试，教学楼302', d, { time: '15:00' })])).toBe(2);
  expect(size([on('下午2点面试，带身份证', d, { time: '14:00' })], [on('第3组面试，带身份证', d, { time: '14:00' })])).toBe(2);
  expect(size([on('3月18日交作业', d), on('买票', t), on('开会', t)], [on('交作业1', d), on('交作业2', d)])).toBe(5);
  expect(size([on('交表1', d)], [on('Submit form 2', d)])).toBe(2);
  expect(size([on('交回执', d)], [on('Pay the fee', '2027-03-19')])).toBe(2);
});
