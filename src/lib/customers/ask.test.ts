import { expect, it } from 'vitest';
import { beginAsking, cancelsAsk, goodAsks, takeAnswer, withAnswers, type AskItem, type Asking } from './ask';

const name: AskItem = { key: 'callName', label: '称呼', question: '怎么称呼你？' };
const phone: AskItem = { key: 'phone', label: '电话', question: '留个电话吧' };
const many: AskItem = { key: 'custom', label: '人数', question: '一共几位？' };
const at = (...left: AskItem[]): Asking => ({ left, got: [], said: '我要报名', misses: 0 });

it('依次问，答完把结果写在原话下面', () => {
  let turn = takeAnswer(at(name, phone, many), '小林');
  expect(turn).toMatchObject({ do: 'ask', say: '留个电话吧', saved: { key: 'callName', value: '小林' } });
  if (turn.do !== 'ask') throw new Error();
  turn = takeAnswer(turn.asking, '我的是 138 0000 0000 微信同号');
  expect(turn).toMatchObject({ do: 'ask', say: '一共几位？', saved: { value: '138 0000 0000' } });
  if (turn.do !== 'ask') throw new Error();
  turn = takeAnswer(turn.asking, '没有');
  expect(turn.do).toBe('done');
  if (turn.do !== 'done') throw new Error();
  expect(withAnswers(turn.asking)).toBe('我要报名\n称呼：小林\n电话：138 0000 0000\n人数：没有');
});

it('已经知道的不再问，自己加的每次都问', () => {
  const known = [{ key: 'phone', value: '138' }, { key: 'custom:人数', value: '2' }];
  expect(beginAsking([name, phone, many], known, '报名')).toEqual({ left: [name, many], got: [{ key: 'phone', label: '电话', value: '138' }], said: '报名', misses: 0 });
});

it('跳过、取消、答错、反问', () => {
  expect(takeAnswer(at(phone, many), '没有')).toMatchObject({ do: 'ask', say: '一共几位？', saved: undefined });
  expect(takeAnswer(at(phone), '跳过')).toMatchObject({ do: 'done', saved: undefined });
  expect(takeAnswer(at(name), '算了。')).toMatchObject({ do: 'cancel' });
  expect(takeAnswer(at(phone), '123')).toMatchObject({ do: 'ask', say: expect.stringContaining('好像不对'), asking: { misses: 1 } });
  expect(takeAnswer({ ...at(phone), misses: 2 }, '123')).toEqual({ do: 'aside' });
  expect(takeAnswer(at(name), '你们几点关门？')).toMatchObject({ do: 'aside', asking: { misses: 1 } });
  expect(takeAnswer(at(name), '营业时间', 'word')).toMatchObject({ do: 'aside' });
  // 号码写在问句里也算答了
  expect(takeAnswer(at(phone), '13800000000 可以吗？')).toMatchObject({ do: 'done', saved: { value: '13800000000' } });
  // 发来图片或表情，没有文字
  expect(takeAnswer(at(name), '')).toMatchObject({ do: 'ask', say: name.question, asking: { misses: 1 } });
  expect(takeAnswer(at({ key: 'email', label: 'Email', question: 'Your email?' }), 'nope at all')).toMatchObject({ do: 'ask', say: expect.stringContaining("doesn't look right") });
});

it('名称和问的话都要写，名称不重复', () => {
  expect(goodAsks([name, many])).toBe(true);
  expect(goodAsks([])).toBe(false);
  expect(goodAsks([many, { ...many, label: ' 人数 ' }])).toBe(false);
  expect(goodAsks([{ ...many, question: ' ' }])).toBe(false);
});

it('各种说法的不填了都停下，只是改主意的不算', () => {
  for (const text of ['算了，不约了', '临时有事，下次吧', '不约了，谢谢', '那就取消预约吧', '我们不去了', '帮我取消', 'please cancel', '还是改天再说']) expect([text, takeAnswer(at(many), text).do]).toEqual([text, 'cancel']);
  expect(takeAnswer(at(many), '算了，还是周六吧')).toMatchObject({ do: 'done', saved: { value: '算了，还是周六吧' } });
  for (const text of ['不用了', '2位，我不去', '4位，以后再说', 'Main St. stop', '不来']) expect([text, takeAnswer(at(many), text).do]).toEqual([text, 'done']);
  // 很长的话也要很快判断完
  const began = Date.now();
  for (const x of ['我想', '那就', '我要', '还是', '取消了']) takeAnswer(at(many), x.repeat(2000) + '吃');
  expect(Date.now() - began).toBeLessThan(500);
  expect(takeAnswer(at(phone), '不用了').do).toBe('cancel');
});

it('不把图片、招呼、少几位的号码当成答案，号码可以补发', () => {
  for (const text of ['[图片]', '[贴纸👍]', '你好', '好的', '/start', '13800138000']) expect([text, takeAnswer(at(name), text)]).toMatchObject([text, { do: 'ask', say: name.question }]);
  expect(takeAnswer(at(many), '[图片]').do).toBe('ask');
  expect(takeAnswer(at({ ...many, question: '发张照片看看' }), '[图片]').do).toBe('done');
  expect(takeAnswer(at(name), 'Imran')).toMatchObject({ saved: { value: 'Imran' } });
  expect(takeAnswer(at(name), "I'm Ann")).toMatchObject({ saved: { value: 'Ann' } });
  expect(takeAnswer(at(name), '我叫周周。')).toMatchObject({ saved: { value: '周周' } });
  expect(takeAnswer(at(phone), '1380013')).toMatchObject({ do: 'ask', asking: { misses: 1 } });
  expect(takeAnswer(at(phone), '6512 3456')).toMatchObject({ do: 'done' });
  const wrong = { ...at(many), got: [{ key: 'phone' as const, label: '电话', value: '1234567' }] };
  expect(takeAnswer(wrong, '发错了，13800138000')).toMatchObject({ do: 'ask', say: many.question, saved: { key: 'phone', value: '13800138000' }, asking: { left: [many], got: [{ value: '13800138000' }] } });
  for (const question of ['几号来？', '什么时候方便联系您？', 'What is the number of guests?'])
    expect(takeAnswer({ ...wrong, left: [{ ...many, question }] }, '发错了，13900139000')).toMatchObject({ do: 'ask', say: question, saved: { key: 'phone', value: '13900139000' } });
  expect(takeAnswer(wrong, '不好意思刚才电话号码发错了，应该是13900139000')).toMatchObject({ do: 'ask', saved: { key: 'phone' } });
  for (const text of ['朝阳区建国路，收件人小王，13900139000', '请打我同事的手机 13900139000']) expect(takeAnswer({ ...wrong, left: [{ ...many, question: '送到哪里？' }] }, text)).toMatchObject({ do: 'done', saved: { key: 'custom', value: text } });
  for (const text of ['我的手机号是13900139000', '换个号码 13900139000', 'my number is 13900139000']) expect(takeAnswer(wrong, text)).toMatchObject({ do: 'ask', saved: { key: 'phone', value: '13900139000' } });
  expect(takeAnswer({ ...wrong, left: [{ ...many, question: '送到哪里？' }] }, '小王 13900139000')).toMatchObject({ do: 'done' });
  // 问的就是另一个号码
  for (const question of ['会员号是多少？', '备用号？', 'Backup number?']) expect(takeAnswer({ ...wrong, left: [{ ...many, question }] }, '13900139000')).toMatchObject({ do: 'done', saved: { key: 'custom' } });
  expect(takeAnswer({ ...wrong, left: [{ ...many, label: '紧急联系人电话' }] }, '13900139000')).toMatchObject({ do: 'done', saved: { key: 'custom', value: '13900139000' } });
});

it('问句里的回答算数；和别的词一样的，再说一遍就算', () => {
  expect(takeAnswer(at(many), '3位，可以吗？')).toMatchObject({ do: 'done', saved: { value: '3位' } });
  for (const text of ['带狗可以吗', '一个人不可以吗？', '一起去可以吗？', '能带一只狗，可以吗？']) expect([text, takeAnswer(at(many), text).do]).toEqual([text, 'aside']);
  for (const text of ['你们几点关门', '在哪里', '多少钱一位', '有没有停车位', '怎么预约', '请问有包间吗，谢谢', 'How much is it']) {
    expect([text, takeAnswer(at(many), text).do]).toEqual([text, 'aside']);
    expect([text, takeAnswer(at(name), text).do]).toEqual([text, 'aside']);
  }
  for (const text of ['下午几点都行', '周六，几点都没问题']) expect(takeAnswer(at(many), text).do).toBe('done');
  for (const text of ['手机怎么都打不开', '怎么退款？']) expect(takeAnswer(at({ ...many, label: '问题', question: '遇到什么问题？' }), text)).toMatchObject({ do: 'done', saved: { value: text } });
  for (const [question, text] of [['需要几位？', '你们几点关门？'], ['需要停车位吗？', '停车收费吗？'], ['帮您预约哪天？', '你们几点关门？'], ['What do you need the room for?', 'Is parking free?'], ['What day do you need?', 'What time do you close?']]) expect(takeAnswer(at({ ...many, question }), text).do).toBe('aside');
  expect(takeAnswer(at({ ...many, question: '需要几位？' }), '3位可以吗？')).toMatchObject({ saved: { value: '3位' } });
  for (const [question, text] of [['您的需求是什么？', '想做个网站，大概多少钱？'], ['有特殊要求吗？', '能不能安排靠窗的位置？'], ['How can I help you?', 'How do I reset my password?'], ['请简单说明情况', '洗衣机怎么都不转'], ['请问有什么可以帮您？', '怎么退款'], ['What do you need?', 'Is it open?'], ['Any questions?', 'Is it open?']])
    expect(takeAnswer(at({ ...many, question }), text)).toMatchObject({ do: 'done', saved: { value: text } });
  // 没认出来是回答，原样再说一遍就算
  const unsure = takeAnswer(at(many), '看你们几点有空');
  if (unsure.do !== 'aside' || !unsure.asking) throw new Error();
  expect(takeAnswer(unsure.asking, '看你们几点有空').do).toBe('done');
  const once = takeAnswer(at(many), '周六', 'word');
  if (once.do !== 'aside' || !once.asking) throw new Error();
  expect(takeAnswer(once.asking, '周六', 'word')).toMatchObject({ do: 'done', saved: { value: '周六' } });
  expect(takeAnswer(once.asking, '营业时间', 'word').do).toBe('aside');
  expect(takeAnswer(once.asking, '找真人', 'human').do).toBe('aside');
  expect(takeAnswer(at(name), '预约', 'again')).toMatchObject({ do: 'ask', say: name.question });
});

it('问哪天：过去的再问一遍，“后天”写上日期，说不清的照原样记', () => {
  const day: AskItem = { key: 'custom', label: '哪天', question: '哪天来？' };
  const now = new Date('2026-12-26T03:00:00Z'); // 周六
  const answer = (text: string, item = day, aside?: string) => takeAnswer({ ...at(item), aside }, text, undefined, 'Asia/Shanghai', now);
  const value = (text: string, item = day) => {
    const turn = answer(text, item);
    return 'saved' in turn ? turn.saved?.value : turn.do;
  };
  expect(answer('12月1号')).toMatchObject({ do: 'ask', say: '12月1日 周二已经过了，再说一下是哪天？', asking: { misses: 1 } });
  // 又说一遍就照他说的
  expect(answer('12月1号', day, '12月1号')).toMatchObject({ do: 'done', saved: { value: '12月1号' } });
  expect(value('后天下午三点')).toBe('后天下午三点（12月28日 周一）');
  expect(value('周三')).toBe('周三（12月30日 周三）');
  expect(value('下周六')).toBe('下周六（1月2日 周六）');
  expect(value('这周五')).toBe('ask');
  for (const same of ['12月28日', '1月5号', '十二月三十一号', '12 月 30 号到 1 月 2 号', '周六或者周日', '下午三点', '2月30号', '都行']) expect([same, value(same)]).toEqual([same, same]);
  expect(value('12月1号', { ...day, label: '购买日期', question: '哪天买的？' })).toBe('12月1号');
  expect(value('后天', { ...day, label: '人数', question: '几位？' })).toBe('后天');
});

it('称呼：去掉“我姓”，时间不当成名字', () => {
  expect(takeAnswer(at(name), '我姓陈')).toMatchObject({ saved: { value: '陈' } });
  for (const text of ['9分钟后', '明天下午', '大概两点到']) expect([text, takeAnswer(at(name), text).do]).toEqual([text, 'ask']);
  for (const text of ['陈小姐', '天天', '一点红', '小明天']) expect(takeAnswer(at(name), text)).toMatchObject({ do: 'done', saved: { value: text } });
});

it('认得出是要取消、改时间；问能不能取消、还是要约的不算', () => {
  for (const text of ['我要取消预订', '不想约了', '帮我把周六的预约取消', '预约改到周日', '麻烦改一下预约时间', '临时有事，预约不来了', '取消预约，谢谢', '帮我取消预约好吗', 'cancel my booking', 'Can you cancel my booking?', '你好 我要取消预订', '我临时有事要取消预约', "I'd like to cancel my booking"]) expect([text, cancelsAsk(text)]).toEqual([text, true]);
  for (const text of ['我要预约', '预订周六', '订两个蛋糕', '我想预约周六，可以免费取消吗', '我改天想去，先预约一下', '我上次取消了，想重新预约', '预约后可以改时间吗', '如果下雨可以改期吗？我想预约周日', '你们今天的活动取消了吗', '今天换天蓝色的', 'Book a table, free cancellation?', '取消预约怎么弄', '取消预约收费多少', '取消重新预约']) expect([text, cancelsAsk(text)]).toEqual([text, false]);
});

it('问的是过去的事时不管日期', () => {
  const now = new Date('2026-12-25T03:00:00Z');
  const said = (question: string, text: string) => takeAnswer(at({ key: 'custom', label: '时间', question }), text, undefined, 'Asia/Shanghai', now);
  for (const [question, text] of [['什么时候坏的？', '12月20号'], ['哪天付的款？', '12月20号'], ['什么时候开始漏水？', '12月20号'], ['什么时候取的快递？', '12月20号'], ['什么时候坏的？', '上周三'], ['哪天方便来？', '每周三下午'], ['哪天方便来？', '上周三'], ['入住日期？', '12月2-5号'], ['入住日期？', '1月2号-1月5号']]) expect([text, said(question, text)]).toEqual([text, expect.objectContaining({ do: 'done', saved: expect.objectContaining({ value: text }) })]);
});

it('问到一半说要取消，就不问了；改日期是在回答', () => {
  const day: AskItem = { key: 'custom', label: '哪天', question: '哪天来？' };
  for (const text of ['我要取消预订', '取消预约', '我不来了']) expect([text, takeAnswer(at(day), text).do]).toEqual([text, 'cancel']);
  expect(takeAnswer(at(day), '改到周日').do).toBe('done');
});
