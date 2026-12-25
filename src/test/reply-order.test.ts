import { describe, expect, it } from 'vitest';
import { inOrder, withOrder } from '@/lib/bots/reply-order';
import type { Flow } from '@/types';

const flow = (id: string, priority: number, eventType: Flow['eventType'] = 'message') => ({ id, priority, eventType }) as Flow;
const run = (flows: Flow[], order: string[]) =>
  withOrder(flows, order)
    .filter((f) => f.eventType === 'message')
    .sort((a, b) => a.priority - b.priority)
    .map((f) => f.id);

const flows = [flow('usual', 1000), flow('rule', 50), flow('words', 40), flow('any', 800)];

describe('回复的先后', () => {
  it('没排过时不动', () => {
    expect(withOrder(flows, [])).toBe(flows);
  });

  it('按主人排的先后运行，平时的回答一直在最后', () => {
    expect(run(flows, ['any', 'rule', 'words'])).toEqual(['any', 'rule', 'words', 'usual']);
  });

  it('排过以后新加的：说到某些词的在最前，不挑内容的在后面', () => {
    const more = [...flows, flow('newRule', 50), flow('newAny', 790)];
    expect(run(more, ['any', 'rule', 'words'])).toEqual(['newRule', 'any', 'rule', 'words', 'newAny', 'usual']);
  });

  it('删掉的编号不影响其他的', () => {
    expect(run(flows, ['gone', 'rule', 'words', 'any'])).toEqual(['rule', 'words', 'any', 'usual']);
  });

  it('只排消息，不动别的事件，也不改传进来的', () => {
    const all = [...flows, flow('join', 70, 'notice')];
    const out = withOrder(all, ['rule', 'words']);
    expect(out.find((f) => f.id === 'join')?.priority).toBe(70);
    expect(all.map((f) => f.priority)).toEqual([1000, 50, 40, 800, 70]);
  });

  it('列表用的排法和运行时一样', () => {
    const list = ['words', 'rule', 'any'].map((id) => ({ id, early: id !== 'any' }));
    expect(inOrder(list, ['any', 'rule'], (x) => x).map((x) => x.id)).toEqual(['words', 'any', 'rule']);
  });
});
