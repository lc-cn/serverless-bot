import { useTranslations } from 'next-intl';
import { eventsFor, kindsFor, startOf, type CanvasEvent, type CanvasLink, type Graph, type NodeData } from '@/lib/canvas/graph';
import { useAskItem } from '@/components/bot/ask-fields';
import { canPush, hasGroups } from '@/lib/bots/platform-abilities';
import type { AskItem } from '@/lib/customers/ask';
import { tidy } from '@/lib/canvas/layout';
import { newCheck, newStart, newStep, NOBODY, useTags } from './kinds';

export type Template = {
  id: string;
  name: string;
  group: 'answer' | 'manage';
  /** 用一来一回说明它做什么；开头不是有人说话时 said 为 false */
  talk: { first: string; said: boolean; reply: string };
  graph: Graph;
  /** 试一试里先填好的话 */
  sample: string;
};

type Step = [NodeData, ...links: string[]];

/** 每步写成 [内容, 从哪来]；从哪来是 “序号” 或 “序号 yes” */
function build(steps: Step[]): Graph {
  const nodes = steps.map(([data], i) => ({ id: `n${i + 1}`, x: 0, y: 0, data }));
  const links = steps.flatMap(([, ...from], i) =>
    from.map((f): CanvasLink => {
      const [at, out = 'out'] = f.split(' ');
      return { from: `n${at}`, out: out as CanvasLink['out'], to: `n${i + 1}` };
    }),
  );
  return { nodes: tidy(nodes, links), links };
}

/** 能力库：每个能力就是一张已经连好的图，只列这个平台做得到的 */
export function useTemplates(platform: string, options: { modelId: string; canUseAi: boolean }) {
  const t = useTranslations('Canvas.templates');
  const c = useTranslations('Canvas');
  const f = useTranslations('ReplyFields');
  const tags = useTags();
  const askItem = useAskItem();
  const defaults = { modelId: options.modelId, prompt: f('defaultPrompt'), tags, asks: [askItem('callName'), askItem('phone')], by: 'words' as const, pickName: c('defaultName.pick') };
  /** 资料只在私聊里问；没有群的平台不分 */
  const privately = { where: hasGroups(platform) ? ('private' as const) : ('all' as const) };
  const custom = (id: string): AskItem => ({ key: 'custom', label: t(`${id}.item` as 'signup.item'), question: t(`${id}.question` as 'signup.question') });

  const words = (id: string) => t(`${id}.words` as 'faq.words').split('|');
  const says = (id: string, key = 'reply'): NodeData => ({ kind: 'reply', texts: [t(`${id}.${key}` as 'faq.reply', tags)] });
  const ai = (prompt?: string): NodeData => ({ kind: 'ai', prompt: prompt ?? defaults.prompt, modelId: options.modelId });
  const notify = newStep('notify', defaults);
  const all: [id: string, group: Template['group'], steps: Step[]][] = [
    ['service', 'answer', [[newStart('message', words('service'))], [says('service'), '1'], [newStep('human', defaults), '2']]],
    ['faq', 'answer', [[newStart('message', words('faq'))], [says('faq'), '1']]],
    ['menu', 'answer', [[newStart('message', words('menu'))], [says('menu'), '1']]],
    ['order', 'answer', [[newStart('message', words('order'))], [says('order', 'wait'), '1'], [newStep('fetch', defaults), '2']]],
    ['signup', 'answer', [[{ ...newStart('message', words('signup')), ...privately }], [{ kind: 'ask', items: [...defaults.asks, custom('signup')] }, '1'], [says('signup'), '2'], ...(canPush(platform) ? [[notify, '3'] as Step] : [])]],
    ['remind', 'answer', [[{ ...newStart('message'), ...privately }], [{ kind: 'later', amount: 1, unit: 'day', keeps: false }, '1'], [says('remind'), '2']]],
    ['unpaid', 'answer', [[{ ...newStart('message', words('unpaid')), ...privately }], [says('unpaid', 'wait'), '1'], [{ kind: 'later', amount: 3, unit: 'hour', keeps: true }, '2'], [{ ...newCheck('tag'), tag: t('unpaid.tag') }, '3'], [says('unpaid'), '4 no']]],
    ['offhours', 'answer', [[newStart('message')], [{ ...newCheck('hours'), hours: { from: '09:00', to: '18:00', days: [1, 2, 3, 4, 5, 6, 0] } }, '1'], [{ ...says('offhours'), later: true } as NodeData, '2 no']]],
    ['follow', 'answer', [[newStart('follow')], [says('follow'), '1'], [{ kind: 'tag', op: 'add', tag: t('follow.tag') }, '2']]],
    ['welcome', 'manage', [[newStart('join')], [{ kind: 'wait', seconds: 3 }, '1'], [says('welcome'), '2']]],
    ['request', 'manage', [[newStart('request')], [{ ...newCheck('words'), words: words('request') }, '1'], [{ kind: 'approve', accept: true, reason: '' }, '2 yes'], ...(canPush(platform) ? [[{ kind: 'notify', to: NOBODY, text: t('request.note', tags) }, '2 no'] as Step] : [])]],
    ['clean', 'manage', [[{ ...newStart('message', words('clean')), where: 'group' }], [{ kind: 'recall' }, '1'], [says('clean'), '2']]],
    ['daily', 'manage', [[newStart('time')], [says('daily'), '1']]],
    ['write', 'manage', [[newStart('time')], [ai(t('write.prompt')), '1']]],
  ];
  const templates = all.flatMap(([id, group, steps]): Template[] => {
    const start = steps[0][0] as Extract<NodeData, { kind: 'start' }>;
    const kinds = steps.slice(1).map(([d]) => d.kind);
    const possible = kindsFor(platform, start.event) as string[];
    if (!eventsFor(platform).includes(start.event) || kinds.some((k) => !possible.includes(k))) return [];
    if (!options.canUseAi && kinds.includes('ai')) return [];
    const said = start.event === 'message';
    const first = t(`${id}.first` as 'faq.first');
    return [{ id, group, name: t(`${id}.name` as 'faq.name'), talk: { first, said, reply: t(`${id}.example` as 'faq.example') }, graph: build(steps), sample: said ? first : '' }];
  });
  const blank: Template = {
    id: 'blank',
    group: 'answer',
    name: c('untitled'),
    talk: { first: '', said: true, reply: '' },
    graph: build([[newStart('message')]]),
    sample: c('sample'),
  };
  /** 只有开头的空白流程 */
  const from = (event: CanvasEvent): Template => ({ ...blank, id: `on-${event}`, graph: build([[newStart(event)]]) });
  return { templates, blank, from };
}

export const sampleOf = (graph: Graph, fallback: string) => {
  const { words, match } = startOf(graph).data;
  return (match === 'regex' ? undefined : words[0]) ?? fallback;
};
