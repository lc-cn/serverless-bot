import { expect, it } from 'vitest';
import { beginAsking, goodAsks, takeAnswer, withAnswers, type AskItem, type Asking } from './ask';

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
  expect(takeAnswer(at(name), '营业时间', true)).toMatchObject({ do: 'aside' });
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
