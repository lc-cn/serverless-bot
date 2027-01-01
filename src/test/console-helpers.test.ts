import { describe, expect, it, vi } from 'vitest';
import { suggestModel } from '@/components/bot/model-picker';
import { withoutMarks } from '@/lib/shared/plain-marks';
import { asHumanRule, stepsOf, type Graph, type NodeData } from '@/lib/canvas/graph';
import { nextRunAt } from '@/lib/runtime/cron-due';

vi.mock('@/i18n/navigation', () => ({ Link: () => null }));

const start: NodeData = {
  kind: 'start', event: 'message', words: ['人工'], where: 'all', at: { repeat: 'daily', time: '09:00', weekday: 1, day: 1 }, timezone: 'UTC',
  to: { type: 'private', id: '', name: '' },
};
const to = { type: 'private' as const, id: '5', name: '我' };
const nodes = (...data: NodeData[]): Graph['nodes'] => data.map((d, i) => ({ id: `n${i}`, x: 0, y: 0, data: d }));

describe('画布和简单规则互相认得', () => {
  it('只有“回一句再叫我来”才当成简单规则', () => {
    const simple: Graph = {
      nodes: nodes(start, { kind: 'reply', texts: ['马上来'] }, { kind: 'human', to }),
      links: [{ from: 'n0', out: 'out', to: 'n1' }, { from: 'n1', out: 'out', to: 'n2' }],
    };
    expect(asHumanRule(simple)).toMatchObject({ start: { words: ['人工'] }, texts: ['马上来'], to, stops: true });
    const notify = (text: string): Graph => ({ ...simple, nodes: nodes(start, simple.nodes[1].data, { kind: 'notify', to, text } as NodeData) });
    expect(asHumanRule(notify('{名字}：{原话}'))).toMatchObject({ to, stops: false });
    expect(asHumanRule(notify('有人报名'))).toBeNull();
    expect(asHumanRule({ ...simple, links: simple.links.slice(0, 1) })).toBeNull();
    expect(asHumanRule({ ...simple, nodes: nodes({ ...start, event: 'join' }, simple.nodes[1].data, simple.nodes[2].data) })).toBeNull();
  });

  it('列出从开头走下去的步骤，没连上的不算', () => {
    const graph: Graph = {
      nodes: nodes(start, { kind: 'check', words: ['x'] }, { kind: 'reply', texts: ['是'] }, { kind: 'reply', texts: ['否'] }),
      links: [{ from: 'n0', out: 'out', to: 'n1' }, { from: 'n1', out: 'yes', to: 'n2' }, { from: 'n1', out: 'no', to: 'n3' }],
    };
    expect(stepsOf(graph).map((d) => d.kind)).toEqual(['check', 'reply']);
    expect(stepsOf({ ...graph, links: [] })).toEqual([]);
  });
});

it('推荐便宜的聊天模型，跳过不能聊天的', () => {
  expect(suggestModel(['text-embedding-3', 'big-chat', 'small-flash'])).toBe('small-flash');
  expect(suggestModel(['whisper-1', 'big-chat'])).toBe('big-chat');
  expect(suggestModel([])).toBe('');
});

it('去掉聊天软件显示不出来的加粗和标题符号，代码不动', () => {
  expect(withoutMarks('## 价格\n**99 元** 起，2 * 3 * 4')).toBe('价格\n99 元 起，2 * 3 * 4');
  expect(withoutMarks('```\n# 注释\n```')).toBe('```\n# 注释\n```');
});

it('按所在时区算下一次发送时间', () => {
  const from = Date.UTC(2026, 0, 1, 0, 30);
  expect(nextRunAt('0 9 * * *', 'Asia/Shanghai', from)).toBe(Date.UTC(2026, 0, 1, 1, 0));
  expect(nextRunAt('0 9 * * *', 'UTC', from)).toBe(Date.UTC(2026, 0, 1, 9, 0));
  expect(nextRunAt('不对', 'UTC', from)).toBeNull();
});

it('只是道谢、应一声的，不算还要回', async () => {
  const { isJustThanks } = await import('@/lib/bots/reply-marks');
  for (const x of ['好的谢谢', '谢谢老板！', 'OK 👍', '嗯嗯，收到～', 'Thank you!']) expect(isJustThanks(x)).toBe(true);
  expect(isJustThanks(`${'嗯'.repeat(38)}在`)).toBe(false);
  for (const x of ['好的，几点取？', '谢谢，还有草莓的吗', '好贵', '行不行', '8 寸']) expect(isJustThanks(x)).toBe(false);
});
