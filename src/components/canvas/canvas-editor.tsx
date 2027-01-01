'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { Background, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow, type Connection, type Edge, type OnConnectEnd, type OnReconnect } from '@xyflow/react';
import { ArrowLeft, LayoutGrid, Loader2, Play, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAskItem } from '@/components/bot/ask-fields';
import type { ReplyOptions } from '@/components/bot/reply-fields';
import { Button } from '@/components/ui/button';
import { Overlay } from '@/components/ui/overlay';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { useRouter } from '@/i18n/navigation';
import { hasGroups } from '@/lib/bots/platform-abilities';
import { canLink, checksFor, eventsFor, findProblems, kindsFor, MAX_NODES, nextOf, reach, repliesTo, startOf, takesAll, type CanvasLink, type CanvasNode, type Graph, type NodeData, type Out, type StepKind } from '@/lib/canvas/graph';
import { NODE_HEIGHT, NODE_WIDTH, tidy } from '@/lib/canvas/layout';
import { cardOfTemplate } from '@/lib/groups/cards';
import { sendJson } from '@/lib/http/send-json';
import { cn } from '@/lib/shared/utils';
import { carriedDraft, dropDraft } from './carried-draft';
import { DRAG_TYPE, SideMenu, ViewTools } from './canvas-tools';
import { EditorContext, type CardNodeType, type EditorState } from './editor-context';
import { lookOf, newStep, useDescribe, useTags, type StepDefaults } from './kinds';
import { Library } from './library';
import { StepEdge, StepNode } from './step-card';
import { StepList, StepSheet } from './step-list';
import { sampleOf, useTemplates, type Template } from './templates';
import { TryPanel } from './try-panel';
import './canvas.css';

export type SavedCanvas = { id: string; name: string; enabled: boolean; graph: Graph };
type Picture = { nodes: CardNodeType[]; links: CanvasLink[] };

const nodeTypes = { card: StepNode };
const edgeTypes = { step: StepEdge };

/** 再小字就看不清了 */
const READABLE = 0.65;
/** 试一试时要看到走了哪条路，可以再小一点 */
const OVERVIEW = 0.5;
/** 步骤多了才需要小地图 */
const MANY = 6;

/** 顶上是工具条，提示放到下面 */
const BELOW = { position: 'bottom-center' } as const;

/** 手机、平板：横向画布看不清，默认用从上到下的列表。和 globals.css 里的 max-stage 一致 */
const phoneQuery = '(width < 56.25rem), (height < 31.25rem), (pointer: coarse)';
const usePhone = () =>
  useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(phoneQuery);
      media.addEventListener('change', changed);
      return () => media.removeEventListener('change', changed);
    },
    () => window.matchMedia(phoneQuery).matches,
    () => false,
  );

const toCard = ({ id, x, y, data }: CanvasNode): CardNodeType => ({ id, type: 'card', position: { x, y }, data });
const toPicture = ({ nodes, links }: Graph): Picture => ({ nodes: nodes.map(toCard), links });
const toGraph = ({ nodes, links }: Picture): Graph => ({
  nodes: nodes.map(({ id, position, data }) => ({ id, x: Math.round(position.x), y: Math.round(position.y), data })),
  links,
});
const arrange = ({ nodes, links }: Picture): Picture => {
  const placed = new Map(tidy(toGraph({ nodes, links }).nodes, links).map((n) => [n.id, n]));
  // 开头那一步不动，其他的跟着它排
  const first = nodes.find((n) => n.data.kind === 'start')!;
  const dx = first.position.x - placed.get(first.id)!.x;
  const dy = first.position.y - placed.get(first.id)!.y;
  return { nodes: nodes.map((n) => ({ ...n, position: { x: placed.get(n.id)!.x + dx, y: placed.get(n.id)!.y + dy } })), links };
};
const unselected = (list: CardNodeType[]) => list.map((n) => ({ ...n, selected: false }));
const firstNext = (links: CanvasLink[], id: string) => nextOf(links, id, 'out') ?? nextOf(links, id, 'yes') ?? nextOf(links, id, 'no');

function Editor({
  bot,
  saved: initial,
  use,
  options,
  usualPrompt,
  managesGroups,
}: {
  bot: { id: string; platform: string; live?: boolean; paused: boolean };
  /** 不传时先从能力库挑一个 */
  saved?: SavedCanvas;
  /** 直接打开能力库里的这一个 */
  use?: string;
  options: ReplyOptions;
  /** 平时用 AI 回答时写的要求，新加的 AI 步骤先照着填 */
  usualPrompt?: string;
  /** 欢迎新人、入群审批、撤回违规在“群管理”里做 */
  managesGroups: boolean;
}) {
  const t = useTranslations('Canvas');
  const router = useRouter();
  const flow = useReactFlow<CardNodeType>();
  const phone = usePhone();
  const tags = useTags();
  const askItem = useAskItem();
  const describe = useDescribe();
  const f = useTranslations('ReplyFields');
  const defaultPrompt = usualPrompt || f('defaultPrompt');
  const home = `/adapter/${bot.platform}/${bot.id}`;
  const base = `/api/bots/${encodeURIComponent(bot.id)}/canvases`;

  const [models, setModels] = useState(options.models);
  const { templates, blank, from } = useTemplates(bot.platform, { modelId: models[0]?.id ?? '', canUseAi: options.canUseAi });

  /** 从简单的表单点“再加几步”过来时，接着用那边填的 */
  const [carried] = useState(() => carriedDraft(`${home}/flow/${initial?.id ?? `new?use=${use}`}`));
  useEffect(dropDraft, []);
  const [picked] = useState(() => (initial ? undefined : [blank, ...templates, ...eventsFor(bot.platform).map(from)].find((x) => x.id === use)));
  const [saved, setSaved] = useState(initial);
  const [name, setName] = useState((initial ? initial.name : carried?.name) ?? (picked ?? blank).name);
  const [picture, setPicture] = useState<Picture>(() => toPicture(carried?.graph ?? (initial ?? picked ?? blank).graph));
  const [sample, setSample] = useState(() => (initial ? sampleOf(initial.graph, t('sample')) : picked?.sample || t('sample')));
  const [library, setLibrary] = useState(!initial && !picked);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const [past, setPast] = useState<Picture[]>([]);
  const [future, setFuture] = useState<Picture[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [cut, setCut] = useState<string | null>(null);
  const [menu, showMenu] = useState<string | null>(null);
  const [hand, setHand] = useState(true);
  const [locked, setLocked] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  /** 松手时插进亮着的那条，不重新算 */
  const overLink = useRef<CanvasLink | undefined>(undefined);
  const [trying, setTrying] = useState(false);
  const [run, setRun] = useState<string[] | null>(null);
  const [asCanvas, setAsCanvas] = useState(false);

  const view = phone && !asCanvas ? 'list' : 'canvas';
  // 平板横过来放得下列表和内容，先打开第一步，右边不空着
  useEffect(() => {
    if (window.matchMedia(phoneQuery).matches && window.innerWidth >= 900) setSelected(startOf(toGraph(latest.current)).id);
  }, []);
  const { nodes, links } = picture;
  const latest = useRef(picture);
  latest.current = picture;
  const canvas = useRef<HTMLDivElement>(null);
  const graph = useMemo(() => toGraph(picture), [picture]);
  const start = startOf(graph);
  const kinds = useMemo(
    () => kindsFor(bot.platform, start.data.event).filter((k) => k !== 'ai' || options.canUseAi),
    [bot.platform, start.data.event, options.canUseAi],
  );
  const problems = useMemo(() => new Map(findProblems(graph, bot.platform).map((p) => [p.id, p.code])), [graph, bot.platform]);
  const connected = useMemo(() => reach(links, start.id), [links, start.id]);
  /** 还没连上、不会执行的第一步 */
  const loose = nodes.find((n) => !connected.has(n.id));
  const dirty = !library && (!saved || saved.name !== name.trim() || JSON.stringify(saved.graph) !== JSON.stringify(graph));

  /** 只打开了一个例子、什么都没改时，离开不用问 */
  const touched = dirty && (Boolean(saved) || Boolean(carried) || past.length > 0 || ![blank, ...templates].some((x) => x.name === name.trim()));

  // 浏览器的后退不会触发 beforeunload：有修改时多放一层记录，退到这一层先问要不要保存
  const layered = useRef(false);
  const unsaved = useRef(touched);
  useEffect(() => {
    unsaved.current = touched;
    if (!touched || layered.current) return;
    layered.current = true;
    window.history.pushState(window.history.state, '');
  }, [touched]);
  useEffect(() => {
    const back = () => {
      if (!layered.current) return;
      if (unsaved.current) {
        window.history.pushState(window.history.state, '');
        setLeaving(true);
      } else {
        layered.current = false;
        window.history.back();
      }
    };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  useEffect(() => {
    if (!touched) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [touched]);

  /** 四周留出悬浮菜单和小地图的位置 */
  const fit = (right = 64, smallest = OVERVIEW) =>
    setTimeout(() => {
      if (window.matchMedia(phoneQuery).matches) return void flow.fitView({ duration: 350, padding: '24px', maxZoom: 1, minZoom: 0.15 });
      const box = canvas.current?.getBoundingClientRect();
      const all = flow.getNodesBounds(latest.current.nodes);
      if (!box || !all.width) return;
      const room = { width: box.width - 228 - right, height: box.height - 192 };
      // 大屏幕上步骤少时放大一点
      const zoom = Math.min(box.width > 1800 ? 1.25 : 1, Math.max(smallest, Math.min(room.width / all.width, room.height / all.height)));
      // 放不下时保持看得清的大小，从开头那一步看起
      const first = startOf(toGraph(latest.current));
      const x = all.width * zoom > room.width ? 228 - first.x * zoom : 228 + (room.width - all.width * zoom) / 2 - all.x * zoom;
      const y =
        all.height * zoom > room.height
          ? 96 + room.height / 2 - (first.y + NODE_HEIGHT / 2) * zoom
          : 96 + (room.height - all.height * zoom) / 2 - all.y * zoom;
      void flow.setViewport({ x, y, zoom }, { duration: 350 });
    }, 60);

  /** 操作条、编辑框或菜单伸到画布外面时，把画布挪过去一点 */
  const reveal = () =>
    setTimeout(() => {
      const box = canvas.current?.getBoundingClientRect();
      const seen = canvas.current?.querySelectorAll('[data-reveal],.react-flow__node.selected,.react-flow__node.selected [data-out]');
      if (!box || !seen?.length || window.matchMedia(phoneQuery).matches) return;
      const all = [...seen].map((x) => x.getBoundingClientRect());
      const left = Math.min(...all.map((r) => r.left));
      const top = Math.min(...all.map((r) => r.top));
      const right = Math.max(...all.map((r) => r.right));
      const bottom = Math.max(...all.map((r) => r.bottom));
      // 左下角是缩放按钮，别压在上面
      const edge = { left: box.left + 212, top: box.top + 80, right: box.right - 24, bottom: box.bottom - (left < box.left + 430 ? 78 : 24) };
      const dx = left < edge.left ? edge.left - left : right > edge.right ? Math.max(edge.right - right, edge.left - left) : 0;
      const dy = top < edge.top ? edge.top - top : bottom > edge.bottom ? Math.max(edge.bottom - bottom, edge.top - top) : 0;
      const { x, y, zoom } = flow.getViewport();
      if (dx || dy) void flow.setViewport({ x: x + dx, y: y + dy, zoom }, { duration: 250 });
    }, 80);

  const again = useRef(reveal);
  useEffect(() => {
    again.current = reveal;
  });
  // 编辑框里展开了更多内容，变高以后也要看得全
  useEffect(() => {
    if (!selected) return;
    let height = 0;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      if (height && contentRect.height > height) again.current();
      height = contentRect.height;
    });
    const wait = setTimeout(() => {
      const panel = canvas.current?.querySelector('[data-reveal]:has([data-step-fields])');
      if (panel) observer.observe(panel);
    }, 120);
    return () => {
      clearTimeout(wait);
      observer.disconnect();
    };
  }, [selected]);

  /** 重新排列以后：放得下就让整张图都看得见，再给打开的编辑框让出位置 */
  const settle = () =>
    setTimeout(() => {
      const box = canvas.current?.getBoundingClientRect();
      const all = flow.getNodesBounds(latest.current.nodes);
      if (!box || window.matchMedia(phoneQuery).matches || all.width * READABLE > box.width - 292 || all.height * READABLE > box.height - 192) return void reveal();
      fit();
      setTimeout(reveal, 450);
    }, 60);

  const editing = useRef<string | null>(null);
  const remember = () => {
    const before = latest.current;
    setPast((p) => [...p.slice(-49), before]);
    setFuture([]);
    editing.current = null;
  };
  const change = (next: Picture) => {
    const more = (kind: StepKind) => {
      const count = (list: CardNodeType[]) => list.filter((n) => n.data.kind === kind).length;
      return count(next.nodes) > count(latest.current.nodes);
    };
    // 资料只能在私聊里问，删消息只在群里有用，加上这一步时把开头也改好
    const where = !hasGroups(bot.platform) ? undefined : more('ask') ? 'private' : more('recall') || more('moderate') ? 'group' : undefined;
    if (where && where !== start.data.where && start.data.event === 'message') toast.info(t(`whereChanged.${where}`), BELOW);
    remember();
    setRun(null);
    setPicture(where ? { ...next, nodes: next.nodes.map((n) => (n.data.kind === 'start' ? { ...n, data: { ...n.data, where } } : n)) } : next);
  };
  const travel = (from: Picture[], setFrom: typeof setPast, setTo: typeof setPast) => {
    const to = from.at(-1);
    if (!to) return;
    const now = latest.current;
    setTo((list) => [...list, now]);
    setFrom(from.slice(0, -1));
    setPicture({ ...to, nodes: unselected(to.nodes) });
    setRun(null);
    setSelected(null);
    editing.current = null;
  };
  const undo = () => travel(past, setPast, setFuture);
  const redo = () => travel(future, setFuture, setPast);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || (e.target as Element).closest('input,textarea')) return;
      e.preventDefault();
      if (!locked && !library) (e.shiftKey ? redo : undo)();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const select = (id: string | null) => {
    setCut(null);
    // 在编辑框里点来点去不算重新选择
    if (id && id === selected && !trying) return;
    editing.current = null;
    setTrying(false);
    setRun(null);
    setSelected(id);
    setPicture((p) => ({ ...p, nodes: p.nodes.map((n) => ({ ...n, selected: n.id === id })) }));
    if (id) reveal();
  };
  const stepDefaults = (): StepDefaults => ({
    modelId: models[0]?.id ?? '',
    prompt: defaultPrompt,
    tags: { ...tags, note: start.data.event === 'message' ? tags.note : t(`noteFor.${start.data.event}`, tags) },
    asks: [askItem('callName'), askItem('phone')],
    by: checksFor(bot.platform, start.data.event)[0],
    pickName: t('defaultName.pick'),
    keepAs: repliesTo(bot.platform, start.data.event) ? undefined : t('defaultName.result'),
  });
  const added = (kind: StepKind, position = { x: 0, y: 0 }): CardNodeType | null => {
    if (latest.current.nodes.length >= MAX_NODES) {
      toast.error(t('tooMany', { max: MAX_NODES }), BELOW);
      return null;
    }
    const data = newStep(kind, stepDefaults());
    return { id: `n${crypto.randomUUID().slice(0, 8)}`, type: 'card', position, data, selected: true };
  };
  const show = (id: string) => {
    showMenu(null);
    setTrying(false);
    setSelected(id);
    reveal();
  };
  /** 接在 from 的这个出口后面，原来的下一步顺延 */
  const insert = (from: string, out: Out, kind: StepKind) => {
    const node = added(kind);
    if (!node) return;
    const { nodes, links } = latest.current;
    const after = nextOf(links, from, out);
    const next: CanvasLink[] = [...links.filter((l) => !(l.from === from && l.out === out)), { from, out, to: node.id }];
    if (after) next.push({ from: node.id, out: kind === 'check' ? 'yes' : 'out', to: after });
    change(arrange({ nodes: [...unselected(nodes), node], links: next }));
    show(node.id);
    settle();
  };
  /** 点左侧菜单：接在选中的步骤后面；没选就接在最后 */
  const append = (kind: StepKind) => {
    const { nodes, links } = latest.current;
    const outOf = (id: string): Out => (nodes.find((n) => n.id === id)?.data.kind === 'check' ? 'yes' : 'out');
    if (selected) return insert(selected, outOf(selected), kind);
    // 没有选中步骤又分了岔，不知道要接在哪边
    if (nodes.some((n) => n.data.kind === 'check')) {
      toast.info(t('pickPlace'), BELOW);
      return;
    }
    let at = start.id;
    for (let to = nextOf(links, at, 'out'); to; to = nextOf(links, at, 'out')) at = to;
    insert(at, 'out', kind);
  };
  /** 删掉几步，前后自动接上 */
  const remove = (ids: string[]) => {
    let { nodes, links } = latest.current;
    for (const id of ids) {
      const after = firstNext(links, id);
      links = links.filter((l) => l.from !== id).flatMap((l) => (l.to !== id ? [l] : after ? [{ ...l, to: after }] : []));
      nodes = nodes.filter((n) => n.id !== id);
    }
    change(arrange({ nodes, links }));
    setSelected(null);
    settle();
  };
  /** 只断开连线，步骤留着 */
  const unlink = (from: string, out: Out) => {
    const { nodes, links } = latest.current;
    change({ nodes, links: links.filter((l) => !(l.from === from && l.out === out)) });
    setCut(null);
  };
  const pickLink = (from: string, out: Out) => {
    select(null);
    setCut(edgeIdOf({ from, out }));
  };
  /** 和前一步或后一步换位置；连着分支或开头的不能换 */
  const neighbor = (id: string, by: -1 | 1): string | undefined => {
    const { nodes, links } = latest.current;
    const plain = (x: string | undefined) => (nodes.some((n) => n.id === x && n.data.kind !== 'check' && n.data.kind !== 'start') ? x : undefined);
    const only = (x: string | undefined) => (links.filter((l) => l.to === x).length === 1 ? x : undefined);
    return plain(id) && plain(by < 0 ? links.find((l) => l.to === only(id))?.from : only(nextOf(links, id, 'out')));
  };
  const move = (id: string, by: -1 | 1) => {
    const other = neighbor(id, by);
    if (!other) return;
    const [a, b] = by < 0 ? [other, id] : [id, other];
    const { nodes, links } = latest.current;
    const next = links.flatMap((l): CanvasLink[] => {
      if (l.from === a) return [{ ...l, from: b, to: a }];
      if (l.from === b) return [{ ...l, from: a }];
      return [l.to === a ? { ...l, to: b } : l];
    });
    change(arrange({ nodes, links: next }));
    settle();
    // 手机上编辑框盖住了列表，说一声换到了哪里
    if (phone) toast.success(t(by < 0 ? 'movedUp' : 'movedDown'), { duration: 2000 });
  };
  /** 拖着的这一步盖住了哪条线 */
  const under = (id: string): CanvasLink | undefined => {
    const { nodes, links } = latest.current;
    const node = nodes.find((n) => n.id === id);
    const box = canvas.current?.querySelector(`.react-flow__node[data-id="${id}"]`)?.getBoundingClientRect();
    if (!box || !node || node.data.kind === 'start' || node.data.kind === 'check') return;
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
    // 不用对得很准，卡片大致盖住那条线就行
    const others = links.filter((l) => l.from !== id && l.to !== id);
    return [0, -20, 20, -36, 36].flatMap((dy) => [0, -50, 50].map((dx) => [dx, dy])).reduce<CanvasLink | undefined>((found, [dx, dy]) => found ?? edgeAt(x + dx, y + dy, others), undefined);
  };
  /** 把画布上已有的一步拖到一条线上：从原来的地方取出来，插进这条线 */
  const dropNode = (id: string) => {
    const hit = overLink.current;
    overLink.current = undefined;
    setOver(null);
    if (!hit) return;
    const { nodes, links } = latest.current;
    const after = nextOf(links, id, 'out');
    const rest = links.filter((l) => l.from !== id && l !== hit).flatMap((l) => (l.to !== id ? [l] : after ? [{ ...l, to: after }] : []));
    // 拖动前的样子已经记下，这里不再记一次
    setRun(null);
    setPicture(arrange({ nodes, links: [...rest, { ...hit, to: id }, { from: id, out: 'out', to: hit.to }] }));
    settle();
  };
  const swap = (id: string, patch?: Partial<NodeData>) => {
    const { nodes, links } = latest.current;
    change({ nodes: patch ? nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } as NodeData } : n)) : nodes, links: links.map((l) => (l.from === id ? { ...l, out: l.out === 'yes' ? 'no' : 'yes' } : l)) });
  };
  /** 换成别的做法，位置和前后的连线不变 */
  const convert = (id: string, kind: StepKind) => {
    const { nodes, links } = latest.current;
    const after = firstNext(links, id);
    const next = links.filter((l) => l.from !== id);
    if (after) next.push({ from: id, out: kind === 'check' ? 'yes' : 'out', to: after });
    const data = newStep(kind, stepDefaults());
    change({ nodes: nodes.map((n) => (n.id === id ? { ...n, data } : n)), links: next });
    reveal();
  };
  const edit = (id: string, patch: Partial<NodeData>) => {
    // 连续打字只算一步撤销
    if (editing.current !== id) {
      remember();
      editing.current = id;
    }
    setRun(null);
    setPicture((p) => ({ ...p, nodes: p.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } as NodeData } : n)) }));
  };
  const connect = ({ source, sourceHandle, target }: Connection) => {
    const out = (sourceHandle ?? 'out') as Out;
    change({ nodes, links: [...links.filter((l) => !(l.from === source && l.out === out)), { from: source, out, to: target }] });
  };
  /** 拖出一条线放在空白处：在这个出口加一步 */
  const dropLink: OnConnectEnd = (_, { fromHandle, toHandle, toNode, isValid }) => {
    if (toNode && isValid === false && fromHandle?.type === 'source' && toNode.id !== fromHandle.nodeId) {
      toast.info(t(toNode.id === start.id ? 'noLinkStart' : 'noLinkLoop'), BELOW);
      return;
    }
    if (fromHandle?.type !== 'source' || toHandle || toNode) return;
    setMenu(`${fromHandle.nodeId} ${fromHandle.id ?? 'out'}`);
  };
  /** 拖着线的一头接到别处 */
  const reconnect: OnReconnect = (old, { source, sourceHandle, target }) => {
    const out = (sourceHandle ?? 'out') as Out;
    const rest = links.filter((l) => edgeIdOf(l) !== old.id && !(l.from === source && l.out === out));
    if (!canLink(rest, source, target)) return;
    change({ nodes, links: [...rest, { from: source, out, to: target }] });
  };
  const drop = (e: React.DragEvent) => {
    const kind = e.dataTransfer.getData(DRAG_TYPE) as StepKind;
    if (locked || !kinds.includes(kind)) return;
    e.preventDefault();
    // 放在连线上就直接插进去
    const hit = edgeAt(e.clientX, e.clientY, links);
    if (hit) return insert(hit.from, hit.out, kind);
    // 放在还空着的出口旁边，就接在那里
    const open = [...(canvas.current?.querySelectorAll<HTMLElement>('[data-out]') ?? [])].find((x) => {
      const r = x.querySelector('button')?.getBoundingClientRect();
      return r && e.clientX > r.left - 48 && e.clientX < r.right + 48 && e.clientY > r.top - 48 && e.clientY < r.bottom + 48;
    });
    if (open) {
      const [from, out] = open.dataset.out!.split(' ');
      return insert(from, out as Out, kind);
    }
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const node = added(kind, { x: p.x - NODE_WIDTH / 2, y: p.y - NODE_HEIGHT / 2 });
    if (!node) return;
    change({ nodes: [...unselected(nodes), node], links });
    show(node.id);
  };

  /** 键盘上按回车打开选中的步骤，按 Esc 收起并回到它上面 */
  const pressed = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const node = target.classList.contains('react-flow__node') ? target.dataset.id : undefined;
    if (node && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      e.stopPropagation();
      select(node);
      setTimeout(() => {
        const panels = canvas.current?.querySelectorAll('.react-flow__node-toolbar');
        const panel = [...(panels ?? [])].at(-1);
        panel?.querySelector<HTMLElement>('input,textarea,button')?.focus();
      }, 100);
    } else if (e.key === 'Escape' && selected && (node || target.closest('.react-flow__node-toolbar')) && target.ariaExpanded !== 'true') {
      e.stopPropagation();
      const id = selected;
      select(null);
      canvas.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)?.focus();
    }
  };

  const open = (template: Template) => {
    if (template.id === 'daily' && !touched) return router.push(`/schedule/new?example=morning&bot=${encodeURIComponent(bot.id)}`);
    const card = managesGroups && !touched ? cardOfTemplate(bot.platform, template.id) : undefined;
    if (card) return router.push(`${home}?tab=groups&card=${card}`);
    setPicture(toPicture(template.graph));
    // 自己改过的名称留着
    if (!saved && [blank, ...templates].some((x) => x.name === name)) setName(template.name);
    setSample(template.sample || t('sample'));
    // 换掉已经有内容的图时，可以撤销回来
    if (nodes.length > 1 || past.length > 0) remember();
    setRun(null);
    setTrying(false);
    setSelected(null);
    setLibrary(false);
    fit();
  };

  const showProblem = () => {
    const first = problems.keys().next().value;
    if (first) select(first);
  };
  /** turnOn 不传时保持原来的开关；新的流程填好了就直接开启 */
  const save = async (turnOn?: boolean): Promise<boolean> => {
    const ready = problems.size === 0;
    if (!ready && (turnOn || (saved?.enabled && turnOn === undefined))) {
      toast.error(t('unfinished'), BELOW);
      showProblem();
      return false;
    }
    const enabled = turnOn ?? saved?.enabled ?? ready;
    setSaving(true);
    // 没起名字的，用说到的词当名字，多几个也分得清
    const { event, words, match } = start.data;
    const title = name.trim() || blank.name;
    const check = nodes.find((n) => n.data.kind === 'check' && connected.has(n.id));
    const firstCheck = (check && describe(check.data).text.slice(0, 60)) || title;
    const body = { name: title !== blank.name ? title : event === 'message' && words.length && match !== 'regex' ? words.slice(0, 3).join(t('comma')) : event === 'message' ? firstCheck : t(`event.${event}`), enabled, graph };
    const result = await sendJson<{ canvas: SavedCanvas }>(saved ? `${base}/${saved.id}` : base, saved ? 'PATCH' : 'POST', body, t('saveFailed'));
    setSaving(false);
    if (!result) return false;
    const { id } = result.canvas;
    setSaved({ id, ...body });
    // 保存时又改了名称的，不盖掉
    setName((now) => (now === name ? body.name : now));
    // 地址换成这个流程自己的，刷新后还在这里
    if (!saved) window.history.replaceState(null, '', window.location.pathname.replace(/\/new$/, `/${id}`));
    const took = saved?.enabled && startOf(saved.graph).data.where === 'all' && takesAll(saved.graph);
    if (loose) toast.warning(t('savedLoose'), { ...BELOW, description: t('looseCount', { count: nodes.length - connected.size }) });
    else if (enabled && !took && event === 'message' && start.data.where === 'all' && takesAll(graph)) toast.warning(t('takesAll'), { ...BELOW, duration: 10_000, description: t(graph.nodes.some((n) => n.data.kind === 'check') ? 'takesAllHint' : 'takesAllHintPlain') });
    else toast.success(t(enabled ? (saved?.enabled ? 'saved' : bot.paused ? 'savedOnPaused' : 'savedOn') : ready ? 'savedOff' : 'savedDraft'), BELOW);
    return true;
  };
  const leave = () => {
    // 到点开始的列在“自动消息”里，别的在“自动回复”里
    router.push(`${home}?tab=${startOf(graph).data.event === 'time' ? 'auto' : 'reply'}`);
    router.refresh();
  };

  const setMenu = useCallback((next: string | null) => {
    showMenu(next);
    if (next) reveal();
    // reveal 只用到 ref 和 React Flow 的实例
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const context: EditorState = {
    bot, nodes, links, kinds, problems, connected, models, vendors: options.vendors, canUseImages: options.canUseImages, run, over, selected, menu, setMenu, phone, asList: view === 'list', locked,
    addModel: (model) => setModels((list) => [...list, model]),
    select, insert, remove, pickLink, swap, neighbor, move, unlink, convert, edit,
  };
  const edges: Edge[] = links.map((l) => ({ id: edgeIdOf(l), source: l.from, sourceHandle: l.out, target: l.to, type: 'step', selected: edgeIdOf(l) === cut }));

  const tryButton = (
    <Button
      type="button"
      variant="outline"
      onClick={() => {
        select(null);
        setTrying(true);
        if (view === 'canvas') fit(phone ? 64 : 390, OVERVIEW);
      }}
    >
      <Play aria-hidden /> {t('try')}
    </Button>
  );

  return (
    <EditorContext value={context}>
      <div className="bot-canvas-page relative flex h-dvh flex-col overflow-hidden bg-background">
        <header
          className={cn(
            'glass-float z-20 flex flex-wrap items-center gap-2 border-b px-3 py-2 md:flex-nowrap short:py-1',
            'stage:absolute stage:top-3.5 stage:left-3.5 stage:right-3.5 stage:flex-nowrap stage:rounded-xl stage:border',
          )}
        >
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('back')} title={t('back')} onClick={() => (touched ? setLeaving(true) : leave())}>
            <ArrowLeft />
          </Button>
          <input
            aria-label={t('name')}
            className="min-w-0 flex-1 basis-24 rounded-md border border-transparent bg-transparent px-2 py-1.5 text-base font-semibold text-ellipsis hover:border-border focus-visible:outline-2 focus-visible:outline-ring stage:flex-initial stage:basis-80"
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
          />
          {saved ? (
            <label className="flex items-center gap-2 px-1 text-sm whitespace-nowrap">
              <Switch checked={saved.enabled} disabled={saving} onCheckedChange={(on) => void save(on)} aria-label={t('enabled')} />
              <span className="max-stage:hidden">{t(saved.enabled ? 'on' : 'off')}</span>
            </label>
          ) : null}
          {phone ? (
            <div className="order-last flex w-full flex-wrap items-center gap-1 *:shrink-0 md:order-none md:w-auto md:flex-nowrap">
              <Segmented
                label={t('viewAs')}
                value={view}
                onChange={(next) => {
                  showMenu(null);
                  setAsCanvas(next === 'canvas');
                  if (next === 'canvas') fit();
                }}
                options={(['list', 'canvas'] as const).map((value) => ({ value, label: t(`view.${value}`) }))}
              />
              <Button type="button" variant="ghost" size="icon" aria-label={t('undo')} disabled={past.length === 0} onClick={undo}>
                <Undo2 />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label={t('library')} onClick={() => setLibrary(true)}>
                <LayoutGrid />
              </Button>
              <span className="shrink! flex-1" />
              {tryButton}
            </div>
          ) : null}
          <span className="flex-1 max-stage:hidden" />
          {problems.size > 0 ? (
            <button type="button" className="min-h-9 rounded-lg px-2 text-[13px] whitespace-nowrap text-warning max-stage:hidden underline-offset-4 hover:underline" onClick={showProblem}>
              {t('left', { count: problems.size })}
            </button>
          ) : loose ? (
            <button type="button" className="min-h-9 rounded-lg px-2 text-[13px] whitespace-nowrap text-warning max-stage:hidden underline-offset-4 hover:underline" onClick={() => select(loose.id)}>
              {t('looseCount', { count: nodes.length - connected.size })}
            </button>
          ) : saved?.enabled && dirty ? (
            <span className="px-1 text-[13px] whitespace-nowrap text-muted-foreground max-lg:hidden">{t('afterSaving')}</span>
          ) : null}
          {phone ? null : tryButton}
          <Button type="button" disabled={saving || !dirty} onClick={() => void save()}>
            {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {t(saved ? 'save' : problems.size > 0 ? 'saveDraft' : 'saveAndStart')}
          </Button>
        </header>

        <div className="relative min-h-0 flex-1">
          {view === 'canvas' ? (
            <div ref={canvas} className="bot-canvas absolute inset-0 isolate" onKeyDownCapture={pressed} onDragOver={(e) => e.preventDefault()} onDrop={drop}>
              <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                onNodesChange={(changes) => setPicture((p) => ({ ...p, nodes: changes.applyTo(p.nodes) }))}
                onBeforeDelete={async ({ nodes: gone, edges: lines }) => {
                  // 删除后前后要接上，由 remove 处理
                  const ids = gone.filter((n) => n.data.kind !== 'start').map((n) => n.id);
                  if (ids.length > 0) remove(ids);
                  else if (gone.length === 0 && lines.length > 0) {
                    const cutIds = new Set(lines.map((l) => l.id));
                    change({ nodes, links: links.filter((l) => !cutIds.has(edgeIdOf(l))) });
                  }
                  return false;
                }}
                onNodeDragStart={remember}
                onNodeDrag={(_, node) => {
                  const hit = under(node.id);
                  overLink.current = hit;
                  setOver(hit ? edgeIdOf(hit) : null);
                }}
                onNodeDragStop={(_, node) => dropNode(node.id)}
                onNodeClick={(_, node) => select(node.id)}
                onEdgeClick={(_, edge) => {
                  select(null);
                  setCut(edge.id);
                }}
                onPaneClick={() => select(null)}
                onConnect={connect}
                onConnectEnd={dropLink}
                onReconnect={reconnect}
                edgesReconnectable={!locked}
                isValidConnection={({ source, target }) => target !== start.id && canLink(links, source, target)}
                nodesDraggable={!locked}
                nodesConnectable={!locked}
                panOnDrag={hand || phone ? true : [1, 2]}
                selectionOnDrag={!hand && !phone}
                panOnScroll={!phone}
                elevateEdgesOnSelect={false}
                connectionRadius={48}
                deleteKeyCode={locked ? null : ['Backspace', 'Delete']}
                onInit={() => fit()}
                minZoom={0.15}
                maxZoom={1.6}
              >
                <Background gap={22} size={1.6} />
                {phone || trying || selected || nodes.length <= MANY ? null : (
                  <MiniMap position="bottom-right" pannable zoomable ariaLabel={t('minimap')} nodeBorderRadius={12} nodeClassName={(n: CardNodeType) => `minimap-${lookOf(n.data).tone}`} />
                )}
              </ReactFlow>
              {phone ? null : (
                <>
                  {locked ? null : (
                    <SideMenu
                      onAdd={append}
                      onTidy={() => {
                        change(arrange(latest.current));
                        fit();
                      }}
                      onLibrary={() => setLibrary(true)}
                    />
                  )}
                  <ViewTools
                    hand={hand}
                    setHand={setHand}
                    setLocked={(on) => {
                      select(null);
                      setLocked(on);
                    }}
                    history={{ undo, redo, canUndo: past.length > 0 && !locked, canRedo: future.length > 0 && !locked }}
                    fit={() => fit(64, 0.2)}
                  />
                </>
              )}
            </div>
          ) : (
            <StepList side={trying} />
          )}
          {trying ? (
            <TryPanel
              graph={graph}
              sample={sample}
              setRun={setRun}
              onClose={() => {
                setTrying(false);
                setRun(null);
                if (view === 'canvas') fit();
              }}
            />
          ) : phone && selected && !locked ? (
            <StepSheet key={selected} id={selected} />
          ) : null}
        </div>
      </div>
      {library ? <Library templates={templates} from={from} onOpen={open} platform={bot.platform} onClose={() => (initial || saved || past.length > 0 || nodes.length > 1 ? setLibrary(false) : leave())} /> : null}
      <Overlay isOpen={leaving} onClose={() => setLeaving(false)} title={t('leaveTitle')}>
        <div className="space-y-5">
          <p className="text-sm">{t('leaveText')}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={leave}>
              {t('leaveAnyway')}
            </Button>
            <Button
              type="button"
              disabled={saving}
              onClick={async () => {
                if (await save()) leave();
                else setLeaving(false);
              }}
            >
              {t('saveAndLeave')}
            </Button>
          </div>
        </div>
      </Overlay>
    </EditorContext>
  );
}

/** 屏幕上这个位置压着的连线 */
function edgeAt(x: number, y: number, links: CanvasLink[]) {
  const id = document
    .elementsFromPoint(x, y)
    .map((el) => el.closest<SVGElement>('.react-flow__edge')?.dataset.id)
    .find(Boolean);
  return links.find((l) => edgeIdOf(l) === id);
}

function edgeIdOf({ from, out }: Pick<CanvasLink, 'from' | 'out'>) {
  return `${from}-${out}`;
}

export function CanvasEditor(props: React.ComponentProps<typeof Editor>) {
  return (
    <ReactFlowProvider>
      <Editor {...props} />
    </ReactFlowProvider>
  );
}
