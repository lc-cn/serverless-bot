import { zonedTime } from '@/lib/shared/schedule-time';
import { expect, it } from 'vitest';
import { datesIn, plain, timesIn } from '@/lib/assistant/notes/dates';
import { present, readAnswer, remindAt, type Entry } from '@/lib/assistant/notes/list';
import { readOutput, type Notice } from '@/lib/assistant/notes/prompt';
import { findSecret, hideSecrets } from '@/lib/assistant/secrets';
import { isNotice } from '@/lib/assistant/message';
import { textOfHtml } from '@/lib/assistant/notes/page';

/** 通知里的日期由程序照原文核对：AI 说错了、有两种读法、算不出来的都要问，不能猜 */

const ZONE = 'Asia/Shanghai';
/** 2027-01-04 周一 20:00 */
const NOW = Date.parse('2027-01-04T12:00:00Z');
const MONDAY = '2027-01-04';
const days = (text: string, base = MONDAY) => datesIn(plain(text), base).map((f) => f.days.map((d) => d.slice(2)).join('|'));

it('各种写法的日期', () => {
  const cases: [string, string[], string?][] = [
    ['①1月6日交表 ②1月8日考试', ['27-01-06', '27-01-08']],
    ['1️⃣1月6日', ['27-01-06']],
    ['1.1月6日交\n2.12月30日', ['27-01-06', '26-12-30']],
    ['1/6、1.8、2027-01-09、元月十号', ['27-01-06', '27-01-08', '27-01-09', '27-01-10']],
    ['十五号前', ['27-01-15']],
    ['3号前', ['27-02-03'], '2027-01-20'],
    ['周三，这周五，周一，下周二', ['27-01-06', '27-01-08', '27-01-04|27-01-11', '27-01-12|27-01-05']],
    ['下周三', ['27-01-13'], '2027-01-08'],
    ['明早、后天、大后天、今晚', ['27-01-05', '27-01-06', '27-01-07', '27-01-04']],
    ['1月10日至15日', ['27-01-10', '27-01-15']],
    ['1月28日至2日', ['27-01-28', '27-02-02']],
    ['10-15日', ['27-01-10', '27-01-15']],
    ['本月底，下月3号', ['27-01-31', '27-02-03']],
    ['三天内，两周内', ['27-01-07', '27-01-18']],
    ['1月7日（周三）', ['27-01-07|27-01-06']],
    ['1月6日（周三）', ['27-01-06']],
    ['2月30日', ['']],
    ['腊月二十三前', ['']],
    ['八月十五晚上六点，八月十五日', ['', '27-08-15']],
    ['1月3日', ['27-01-03'], '2026-12-30'],
    ['Jan 15, Friday, 15 January', ['27-01-15', '27-01-15']],
    ['by next Friday, tomorrow', ['27-01-15|27-01-08', '27-01-05']],
    ['3月底前，收到后7日内，7日以内', ['27-03-31', '', '27-01-11']],
    ['下周星期三，明年3月1日', ['27-01-13|27-01-06', '28-03-01']],
    // 不是日期的
    ['3号楼402，12号线，1.5小时，3.5元，每周三，然后天气好', []],
  ];
  for (const [text, want, base] of cases) expect(days(text, base), text).toEqual(want);
  expect(timesIn('中午1点 凌晨12点半 二十点 下午3点1刻 下班后晚上8点').map((t) => t.time)).toEqual(['13:00', '00:30', '20:00', '15:15', '20:00']);
  expect(timesIn('下午3点半 15:00 晚上8点 8点 3pm 今晚12点 早上六点五十').map((t) => t.time)).toEqual(['15:30', '15:00', '20:00', '08:00', '15:00', '23:59', '06:50']);
});

const notice = (source: string, extra: Partial<Notice> = {}): Notice => ({ source, images: [], own: '', sentAt: null, zone: ZONE, now: NOW, zh: true, ...extra });
const items = (...list: object[]) => JSON.stringify({ sent: null, items: list, reply: null });
const first = (source: string, item: object, extra?: Partial<Notice>) => {
  const { list } = readOutput(items({ what: '交表', kind: 'by', ...item }), notice(source, extra))!;
  return list.entries[0];
};

it('AI 说的日期和原文对不上、漏了括号里的周几、没有依据，都变成问他', () => {
  expect(first('1月6日交表', { day: '2027-01-06', words: '1月6日' })).toMatchObject({ day: '2027-01-06' });
  // 抄错一天
  expect(first('1月6日交表', { day: '2027-01-07', words: '1月6日' })).toMatchObject({ day: null, ask: { words: '1月6日', days: ['2027-01-06', '2027-01-07'] } });
  // 原文是 11月6日，抄成了 1月6日
  expect(first('11月6日交表', { day: '2027-01-06', words: '1月6日' })?.day).toBeNull();
  // 没说是哪天，原文算得出来
  expect(first('1月6日交表', { day: null, words: '1月6日' })).toMatchObject({ day: '2027-01-06' });
  // 原文里没有这几个字
  expect(first('尽快交表', { day: '2027-01-06', words: '1月6日' })).toMatchObject({ day: null, ask: { days: ['2027-01-06'] } });
  expect(first('下周五交表', { day: '2027-01-15', words: '下周五' })).toMatchObject({ day: null, ask: { days: ['2027-01-15', '2027-01-08'] } });
  expect(first('1月7日（周三）交表', { day: '2027-01-07', words: '1月7日（周三）' })?.ask?.days).toEqual(['2027-01-07', '2027-01-06']);
  expect(first('腊月二十八前交表', { day: '2027-02-04', words: '腊月二十八前' })).toMatchObject({ day: null, ask: { days: [] } });
  expect(first('请交表', { day: null, words: '' })).toEqual({ what: '交表', kind: 'by', day: null, time: null });
  expect(first('下周五（1月15日）交表', { kind: 'at', day: '2027-01-15', words: '下周五（1月15日）' })?.day).toBe('2027-01-15');
  expect(first('1月24日交表，更正：1月25日', { day: '2027-01-24', words: '1月24日交表，更正：1月25日' })?.ask?.days).toEqual(['2027-01-24', '2027-01-25']);
  // 一段时间：要交的看最后一天，要参加的看第一天
  expect(first('1月10日至15日交表', { day: '2027-01-15', words: '1月10日至15日' })?.day).toBe('2027-01-15');
  expect(first('1月10日至15日交表', { day: '2027-01-10', words: '1月10日至15日' })?.ask?.days).toEqual(['2027-01-15', '2027-01-10']);
  expect(first('1月10日至15日开会', { kind: 'at', day: '2027-01-10', words: '1月10日至15日' })?.day).toBe('2027-01-10');
});

it('“节前”“过两天”问他；几天里挑一天去办的也问', () => {
  expect(first('围棋课还差600元，节前麻烦补一下', { day: null, words: '' })).toMatchObject({ day: null, ask: { words: '节前', days: [] } });
  expect(first('补充协议过两天给我', { day: null, words: '过两天' })?.ask).toEqual({ words: '过两天', days: [] });
  // 有两件没写日期的，说不准是哪件
  const two = items({ what: '交表', kind: 'by' }, { what: '带伞', kind: 'by' });
  expect(readOutput(two, notice('节前交表，记得带伞'))!.list.entries.map((e) => e.ask)).toEqual([undefined, undefined]);
  const pick = (text: string, what: string, day: string, words: string, kind = 'at') => first(text, { what, kind, day, words });
  expect(pick('报到时间是2月27日、28日两天', '报到', '2027-02-27', '2月27日、28日两天')).toMatchObject({ kind: 'by', day: null, ask: { days: ['2027-02-27', '2027-02-28'] } });
  expect(pick('报到时间是2月27日、28日两天', '报到', '2027-02-28', '2月27日、28日两天', 'by')?.day).toBe('2027-02-28');
  // 各班各有日子的，也不替他定
  expect(pick('一班、二班分别于2月27日、28日报到', '报到', '2027-02-27', '2月27日、28日')?.ask?.days).toEqual(['2027-02-27', '2027-02-28']);
  // 连着几天的活动照旧从第一天算
  expect(pick('1月10日至12日注册会计师培训', '参加注册会计师培训', '2027-01-10', '1月10日至12日')).toMatchObject({ kind: 'at', day: '2027-01-10' });
  expect(pick('1月6日前报名，1月10日至12日比赛', '报名', '2027-01-06', '1月6日前报名，1月10日至12日', 'by')?.day).not.toBe('2027-01-12');
  expect(first('1月6日、7日期末考试', { what: '期末考试', kind: 'at', day: '2027-01-06', words: '1月6日、7日' })).toMatchObject({ kind: 'at', day: '2027-01-06' });
});

it('漏掉的“下周一”“明天”也提一句；已经列了的不提', () => {
  const text = '下周一开始暑期实践，这周四晚上8点开行前会';
  const meeting = { what: '行前会', kind: 'at', day: '2027-01-07', time: '20:00', words: '这周四晚上8点' };
  expect(readOutput(items(meeting), notice(text))!.list.more).toEqual(['下周一']);
  expect(readOutput(items(meeting, { what: '暑期实践', kind: 'at', day: '2027-01-11', words: '下周一' }), notice(text))!.list.more).toEqual([]);
});

it('“明天”从原文发出的那天算；落款和转发不是同一天的，问他', () => {
  const sentAt = NOW - 2 * 86_400_000;
  expect(readOutput(items({ what: '带彩笔', day: '2027-01-05', words: '后天' }), notice('后天带彩笔', { sentAt: NOW - 86_400_000 }))!.list.entries[0].day).toBe('2027-01-05');
  expect(readOutput(items({ what: '带彩笔', day: '2027-01-03', words: '明天' }), notice('明天带彩笔', { sentAt }))!.list).toMatchObject({ entries: [], past: ['带彩笔'] });
  const out = JSON.stringify({ sent: '2027-01-02', items: [{ what: '带彩笔', day: '2027-01-05', words: '大后天' }] });
  expect(readOutput(out, notice('大后天带彩笔 1月2日', { sentAt: NOW }))!.list.entries[0].ask?.days).toEqual(['2027-01-07', '2027-01-05']);
});

it('时间：上午下午写明的照原文；漏掉的日期提一句；编出来的网址去掉；不是 JSON 的不算', () => {
  expect(first('1月6日下午3点交表', { day: '2027-01-06', time: '03:00', words: '1月6日下午3点' })?.time).toBe('15:00');
  expect(first('1月6日3点交表', { day: '2027-01-06', time: '15:00', words: '1月6日3点' })?.time).toBe('15:00');
  expect(first('1月6日交表', { day: '2027-01-06', time: '15:00', words: '1月6日' })?.time).toBeNull();
  const { list } = readOutput(items({ what: '交表 https://evil.test/x', day: '2027-01-06', words: '1月6日' }), notice('1月6日交表，1月20日考试，自2019年1月1日起施行'))!;
  expect(list.more).toEqual(['1月20日']);
  expect(list.entries[0].what).toBe('交表');
  expect(readOutput('我看不懂', notice('x'))).toBeNull();
  expect(readOutput(`好的：\n\`\`\`json\n${items()}\n\`\`\``, notice('x'))).toMatchObject({ list: { entries: [] } });
});

it('什么时候叫：截止的前一天晚上 8 点，参加的提前 1 小时；来不及的往后挪，过了的不叫', () => {
  const when = (entry: Partial<Entry>, now = NOW) => {
    const t = remindAt({ what: 'x', kind: 'by', day: '2027-01-08', time: null, ...entry }, ZONE, now);
    return t && new Date(t + 8 * 3_600_000).toISOString().slice(5, 16);
  };
  expect(when({})).toBe('01-07T20:00');
  expect(when({ kind: 'at', time: '15:00' })).toBe('01-08T14:00');
  expect(when({ kind: 'at', time: '07:30' })).toBe('01-07T20:00');
  expect(when({ kind: 'at' })).toBe('01-07T20:00');
  // 现在是 1 月 4 日 20:00，明天截止
  expect(when({ day: '2027-01-05' })).toBe('01-05T07:00');
  expect(when({ day: '2027-01-04', time: '23:59' })).toBe('01-04T21:59');
  expect(when({ day: '2027-01-04', time: '20:10' })).toBeNull();
  expect(when({ day: null })).toBeNull();
  expect(when({ remind: '2027-01-06 20:00' })).toBe('01-06T20:00');
  // 他要的时间在截止以后，不照着做
  expect(when({ remind: '2027-01-09 20:00' })).toBe('01-07T20:00');
});

it('列出来和按钮；他用说的回答也认得', () => {
  const list = {
    entries: [
      { what: '带彩笔', kind: 'by' as const, day: '2027-01-06', time: null },
      { what: '交 120 元', kind: 'by' as const, day: '2027-01-08', time: null },
      { what: '家长会', kind: 'at' as const, day: null, time: null, ask: { words: '下周五', days: ['2027-01-15', '2027-01-08'] } },
    ],
    past: [],
    more: [],
  };
  const { text, choices } = present(list, [], { zone: ZONE, now: NOW, zh: true });
  expect(text).toContain('① 带彩笔（1月6日 周三），明天（1月5日 周二）晚上8:00 叫你');
  expect(text).toContain('③ 家长会，写的是“下周五”，是 1月15日 周五，还是 1月8日 周五？');
  expect(choices.map((c) => c.text)).toEqual(['1月15日', '1月8日', '先设①②', '不用了']);
  for (const c of choices) expect(Array.from(c.text).length).toBeLessThanOrEqual(10);

  expect(readAnswer('15号', list, [], MONDAY, true)).toEqual({ pick: [0, 1, 2], index: 2, day: '2027-01-15' });
  expect(readAnswer('是1月20日。', list, [], MONDAY, true)).toMatchObject({ day: '2027-01-20' });
  expect(readAnswer('只要 1 和 2', list, [], MONDAY, true)).toEqual({ pick: [0, 1], drop: [2] });
  expect(readAnswer('不要②', list, [], MONDAY, true)).toEqual({ pick: [0], drop: [1] });
  expect(readAnswer('都要', list, [], MONDAY, true)).toEqual({ pick: [0, 1] });
  expect(readAnswer('不要了', list, [], MONDAY, true)).toEqual({ none: true });
  expect(readAnswer('不要3', list, [], MONDAY, true)).toEqual({ pick: [0, 1], drop: [2] });
  expect(readAnswer('1月3日', { ...list, entries: [list.entries[2]] }, [], MONDAY, true)).toEqual({ past: '2027-01-03' });
  // 中间聊过别的，这些不是在回答清单
  for (const other of ['明天', '好的', '15号', '不要了', '1和2']) expect(readAnswer(other, list, [], MONDAY, false), other).toBeNull();
  expect(readAnswer('只要 1', list, [], MONDAY, false)).toMatchObject({ pick: [0] });
  for (const other of ['只要 9', '明天下午三点提醒我打电话', '好了', '15号去哪']) expect(readAnswer(other, list, [], MONDAY, true), other).toBeNull();
  expect(present(list, [], { zone: ZONE, now: NOW, zh: false }).choices.map((c) => c.text)).toEqual(['Jan 15', 'Jan 8', 'Set ①② first', 'No thanks']);
});

it('通知里的收款卡号、证件号去掉再用，日期不能跟着没了；会议密码不算秘密', () => {
  const text = '汇款到 6222 0212 3456 7890 128，密码：abc123，请于1月6日前完成';
  expect(hideSecrets(text)).toBe('汇款到 （卡号已去掉），（密码已去掉），请于1月6日前完成');
  expect(findSecret('腾讯会议号：123 456 789\n密码：2468')).toBeNull();
  for (const [x, left] of [['密码是 Ab1!xyz999', 'xyz999'], ['密码：Ab1,xyz999', 'xyz999'], ['密码：aaa111，支付密码：bbb222', 'bbb222'], ['卡号和密码 6222021234567890128 密码：778899', '778899'], ['会议室见。银行密码：246810', '246810']]) expect(hideSecrets(x), x).not.toContain(left);
  const started = performance.now();
  hideSecrets(`密码${' '.repeat(6000)}x`);
  datesIn(plain(`1月${' '.repeat(6000)}x`), MONDAY);
  expect(performance.now() - started).toBeLessThan(1000);
  expect(findSecret('我的支付宝密码是 abcd1234')).toBe('password');
  for (const x of ['【班级通知】下周三带彩笔', '各位家长，明天带伞', '同学们好，明天的实验课改到三号楼上，请带好报告', '[Class notice] Bring pens']) expect(isNotice(x), x).toBe(true);
  for (const x of ['周五前交报告，周四晚上八点催我一下可以吗', '下午三点前交报告这件事已经做完了不用催', '各位好', '大家好！', '我周五前交报告', '周五前交报告', '明天提醒我开会', '通知一下小王明天开会', '老师说的那个快递码多少']) expect(isNotice(x), x).toBe(false);
  expect(textOfHtml('<head><title>放假通知</title><style>x</style></head><body><nav>首页</nav><p>1月<b>6日</b>放假</p><script>bad()</script><p>带伞</p></body>')).toBe('放假通知\n1月6日放假\n带伞');
});

it('英文的一段时间、the 18th 也认得', () => {
  const read = (text: string) => datesIn(text, '2027-09-04', true).map((f) => f.days.join('|'));
  expect(read('Oct 25–29, walk in 9–5')).toEqual(['2027-10-25', '2027-10-29']);
  expect(read('25–29 October')).toEqual(['2027-10-25', '2027-10-29']);
  expect(read('Saturday the 18th, 2 pm')).toEqual(['2027-09-18']);
  expect(read('Thursday–Friday, Nov 18–19')).toEqual(['2027-11-18', '2027-11-19']);
  expect(read('Nov 18 - 9 am, the 3rd floor')).toEqual(['2027-11-18']);
  const on = (text: string) => datesIn(text, '2027-10-20', true).map((f) => f.days);
  expect(on('due Oct 25–29.')).toEqual([['2027-10-25'], ['2027-10-29']]);
  expect(on('Friday the 30th')).toEqual([['2027-10-30', '2027-10-29']]);
  expect(on('Sunday the 17th')).toEqual([['2027-10-17']]);
  expect(on('November the 25th')).toEqual([['2027-11-25']]);
});

it('任选一天的问哪天；金额不当日期；日月年的认得', () => {
  const words = '7月3日、4日,两天里任选一天来';
  expect(first('现场审核安排在7月3日、4日，两天里任选一天来', { what: '现场审核，带户口本', kind: 'by', day: '2027-07-03', words }, { now: zonedTime('2027-06-18', '12:00', 'Asia/Shanghai')! })?.ask?.days).toEqual(['2027-07-03', '2027-07-04']);
  expect(datesIn('一共127.5\n周二前转给学委', '2027-02-28').map((f) => f.days)).toEqual([['2027-03-02']]);
  expect(datesIn('hold it until 21/04/2027', '2027-04-14', true).map((f) => f.days)).toEqual([['2027-04-21']]);
  expect(datesIn('back by 05/06/2027.', '2027-05-04', true).map((f) => f.days)).toEqual([['2027-05-06', '2027-06-05']]);
});
