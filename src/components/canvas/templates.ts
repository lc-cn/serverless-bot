import { useTranslations } from 'next-intl';
import { eventsFor, kindsFor, startOf, type CanvasLink, type Graph, type NodeData } from '@/lib/canvas/graph';
import { tidy } from '@/lib/canvas/layout';
import { newStart, newStep, useTags } from './kinds';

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
  const defaults = { modelId: options.modelId, prompt: f('defaultPrompt'), tags };

  const words = (id: string) => t(`${id}.words` as 'faq.words').split('|');
  const says = (id: string, key = 'reply'): NodeData => ({ kind: 'reply', texts: [t(`${id}.${key}` as 'faq.reply', tags)] });
  const ai = (prompt?: string): NodeData => ({ kind: 'ai', prompt: prompt ?? defaults.prompt, modelId: options.modelId });
  const notify = newStep('notify', defaults);
  const all: [id: string, group: Template['group'], steps: Step[]][] = [
    ['service', 'answer', [[newStart('message')], [{ kind: 'check', words: words('service') }, '1'], [says('service'), '2 yes'], [notify, '3'], [ai(), '2 no']]],
    ['contact', 'answer', [[newStart('message')], [{ kind: 'check', words: words('contact') }, '1'], [says('contact'), '2 yes'], [ai(), '2 no']]],
    ['faq', 'answer', [[newStart('message', words('faq'))], [says('faq'), '1']]],
    ['menu', 'answer', [[newStart('message', words('menu'))], [says('menu'), '1']]],
    ['order', 'answer', [[newStart('message', words('order'))], [says('order', 'wait'), '1'], [newStep('fetch', defaults), '2']]],
    ['signup', 'answer', [[newStart('message', words('signup'))], [says('signup'), '1'], [notify, '2']]],
    ['welcome', 'manage', [[newStart('join')], [{ kind: 'wait', seconds: 3 }, '1'], [says('welcome'), '2']]],
    ['daily', 'manage', [[newStart('time')], [says('daily'), '1']]],
    ['write', 'manage', [[newStart('time')], [ai(t('write.prompt')), '1']]],
  ];
  const templates = all.flatMap(([id, group, steps]): Template[] => {
    const start = steps[0][0] as Extract<NodeData, { kind: 'start' }>;
    const kinds = steps.slice(1).map(([d]) => d.kind);
    const possible = kindsFor(platform, start.event) as string[];
    if (!eventsFor(platform).includes(start.event) || kinds.some((k) => !possible.includes(k))) return [];
    if (!options.canUseAi && kinds.includes('ai')) return [];
    // 能通知同事的平台用 service，不能的用留联系方式的 contact
    if (id === 'contact' && possible.includes('notify')) return [];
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
  return { templates, blank };
}

export const sampleOf = (graph: Graph, fallback: string) => startOf(graph).data.words[0] ?? fallback;
