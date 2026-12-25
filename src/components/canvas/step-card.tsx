'use client';

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  NodeToolbar,
  Position,
  useUpdateNodeInternals,
  useViewport,
  type EdgeProps,
  type NodeProps,
} from '@xyflow/react';
import { ArrowLeft, ArrowRight, ChevronDown, Plus, Replace, Trash2, X } from 'lucide-react';
import { nextOf, outsOf, reach, type NodeData, type Out, type StepKind } from '@/lib/canvas/graph';
import { NODE_HEIGHT, NODE_WIDTH } from '@/lib/canvas/layout';
import { cn } from '@/lib/shared/utils';
import { useEditor, type CardNodeType } from './editor-context';
import { GROUPS, KINDS, lookOf, TONE_CLASS, useDescribe, type Tone } from './kinds';
import { StepFields } from './step-fields';

export const FLOAT = 'rounded-xl border border-border bg-card shadow-surface-sm';
/** 固定在画布四周的工具条；步骤会从后面经过，用毛玻璃 */
export const BAR = 'glass-float rounded-xl border';
export const TOOL =
  'inline-flex h-9 min-w-9 pointer-coarse:h-11 pointer-coarse:min-w-11 items-center justify-center gap-1.5 rounded-lg px-2 text-sm whitespace-nowrap text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-40 aria-pressed:bg-primary-soft aria-pressed:font-medium aria-pressed:text-brand';

export function StepIcon({ icon: Icon, tone }: { icon: React.ComponentType<{ className?: string }>; tone: Tone }) {
  return (
    <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg', TONE_CLASS[tone])}>
      <Icon className="size-4.5" aria-hidden />
    </span>
  );
}

/** 图标、名称和一句话说明；没填好时改为提醒 */
export function StepSummary({ id, data }: { id: string; data: NodeData }) {
  const t = useTranslations('Canvas');
  const { problems, asList, connected } = useEditor();
  const { label, text } = useDescribe()(data);
  const problem = problems.get(id);
  const loose = !connected.has(id);
  return (
    <>
      <StepIcon {...lookOf(data)} />
      <span className="min-w-0 flex-1 text-left">
        <span className="flex items-center gap-1.5 text-sm font-semibold">
          <span className="truncate">{label}</span>
          {loose ? <span className="shrink-0 rounded bg-warning-soft px-1.5 text-[11px] leading-5 font-medium text-warning">{t('loose')}</span> : null}
        </span>
        <span className={cn('line-clamp-2 text-[13px] leading-snug break-words', problem ? 'text-warning' : 'text-muted-foreground')}>
          {problem ? t(problem === 'step' && asList ? 'problem.stepBelow' : `problem.${problem}`) : text}
        </span>
      </span>
    </>
  );
}

function StepMenu({ label, without, onPick, onClose }: { label: string; without?: StepKind; onPick: (kind: StepKind) => void; onClose: () => void }) {
  const t = useTranslations('Canvas');
  const { kinds, phone } = useEditor();
  const [more, setMore] = useState(false);
  const { zoom } = useViewport();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector('button')?.focus({ preventScroll: true });
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Element)) onClose();
    };
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  }, [onClose]);
  const move = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...box.current!.querySelectorAll('button')];
    const at = items.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1);
    items.at(at % items.length)?.focus();
  };
  const menu = (
    <div
      ref={box}
      role="menu"
      aria-label={label}
      data-reveal
      onKeyDown={move}
      // 画布缩小时菜单保持原来的大小
      style={phone ? undefined : { scale: Math.max(1, 1 / zoom), transformOrigin: 'top' }}
      className={cn(
        'nodrag nopan nowheel z-40 max-h-[min(34rem,75dvh)] cursor-default overflow-auto border border-border bg-popover p-1.5 shadow-surface-lg',
        phone ? 'fixed inset-x-0 bottom-0 rounded-t-2xl p-3' : 'absolute top-8 left-1/2 w-72 -translate-x-1/2 rounded-xl',
      )}
    >
      {GROUPS.map(({ key, kinds: all }) => {
        const shown = all.filter((kind) => kinds.includes(kind) && kind !== without);
        if (shown.length === 0) return null;
        if (key === 'more' && !more) {
          return (
            <button key={key} type="button" role="menuitem" className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2 text-left text-sm text-muted-foreground hover:bg-muted focus-visible:bg-muted focus-visible:outline-none" onClick={(e) => {
              e.stopPropagation();
              setMore(true);
            }}>
              <span className="grid size-8 shrink-0 place-items-center">
                <ChevronDown className="size-4.5" aria-hidden />
              </span>
              <span className="min-w-0 truncate">{t('moreSteps', { names: shown.map((kind) => t(`kind.${kind}.label`)).join(t('comma')) })}</span>
            </button>
          );
        }
        return shown.map((kind) => (
        <button
          key={kind}
          type="button"
          role="menuitem"
          className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
          onClick={(e) => {
            e.stopPropagation();
            onPick(kind);
          }}
        >
          <StepIcon {...KINDS[kind]} />
          <span className="min-w-0">
            <span className="block text-sm font-medium">{t(`kind.${kind}.label`)}</span>
            <span className="block text-xs text-muted-foreground">{t(`kind.${kind}.hint`)}</span>
          </span>
        </button>
        ));
      })}
    </div>
  );
  // 画布会缩放，手机上从屏幕底部弹出的菜单要放到它外面
  return phone ? createPortal(menu, document.body) : menu;
}

export function AddStep({ from, out }: { from: string; out: Out }) {
  const t = useTranslations('Canvas');
  const { insert, menu, setMenu, locked } = useEditor();
  const key = `${from} ${out}`;
  const close = useCallback(() => setMenu(null), [setMenu]);
  if (locked) return null;
  return (
    <span className="nodrag nopan pointer-events-auto relative inline-block">
      <button
        type="button"
        aria-label={t('addHere')}
        aria-haspopup="menu"
        aria-expanded={menu === key}
        className="grid size-6 place-items-center rounded-full border border-input bg-card text-muted-foreground after:absolute after:-inset-2 pointer-coarse:after:-inset-3.5 hover:border-primary hover:bg-primary hover:text-primary-foreground focus-visible:outline-2 focus-visible:outline-ring aria-expanded:border-primary aria-expanded:bg-primary aria-expanded:text-primary-foreground"
        onClick={(e) => {
          e.stopPropagation();
          setMenu(menu === key ? null : key);
        }}
      >
        <Plus className="size-4" aria-hidden />
      </button>
      {menu === key ? <StepMenu label={t('addStep')} onClose={close} onPick={(kind) => insert(from, out, kind)} /> : null}
    </span>
  );
}

export function BranchLabel({ from, out }: { from: string; out: 'yes' | 'no' }) {
  const t = useTranslations('Canvas');
  const data = useEditor().nodes.find((n) => n.id === from)?.data;
  const said = data?.kind === 'check' && (data.by ?? 'words') === 'words';
  return <span className="rounded-md bg-warning-soft px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-warning">{t(`${said ? 'out' : 'outPlain'}.${out}`)}</span>;
}

/** 分支后面没有步骤：写明会怎么样 */
export function EmptyOut({ from, out }: { from: string; out: Out }) {
  const t = useTranslations('Canvas');
  const { nodes, links, connected } = useEditor();
  const start = nodes.find((n) => n.data.kind === 'start')?.data;
  if (out === 'out' || !connected.has(from) || start?.kind !== 'start' || start.event !== 'message') return null;
  // 前面已经回过话、办过事的，走到这里就结束，不会再按平时的方式回答
  const acted = nodes.some((n) => !['start', 'check', 'pick', 'wait'].includes(n.data.kind) && n.id !== from && reach(links, n.id).has(from));
  return <span className="text-xs whitespace-nowrap text-muted-foreground">{t(acted ? 'endsHere' : 'asUsual')}</span>;
}

/** 选中后浮在节点上方：删除，或者换成别的做法 */
function StepToolbar({ id, data }: { id: string; data: NodeData }) {
  const t = useTranslations('Canvas');
  const { remove, convert, neighbor, move } = useEditor();
  const [changing, setChanging] = useState(false);
  const close = useCallback(() => setChanging(false), []);
  return (
    <div className={cn(FLOAT, 'nodrag nopan flex cursor-default items-center gap-0.5 p-1')} role="toolbar" aria-label={t('thisStep')} data-reveal>
          <span className="relative">
            <button type="button" className={TOOL} aria-haspopup="menu" aria-expanded={changing} onClick={() => setChanging(!changing)}>
              <Replace className="size-4" aria-hidden /> {t('change')}
            </button>
            {changing ? <StepMenu label={t('change')} without={data.kind === 'start' ? undefined : data.kind} onClose={close} onPick={(kind) => {
              close();
              convert(id, kind);
            }} /> : null}
          </span>
          {([[-1, ArrowLeft, 'moveBack'], [1, ArrowRight, 'moveOn']] as const).map(([by, Icon, key]) =>
            neighbor(id, by) ? (
              <button key={key} type="button" className={TOOL} onClick={() => move(id, by)}>
                <Icon className="size-4" aria-hidden /> {t(key)}
              </button>
            ) : null,
          )}
          <span className="mx-1 h-5 w-px bg-border" />
          <button type="button" className={cn(TOOL, 'hover:text-destructive')} onClick={() => remove([id])}>
            <Trash2 className="size-4" aria-hidden /> {t('remove')}
          </button>
    </div>
  );
}

const OUT_TOP: Record<Out, string> = { out: '50%', yes: '28%', no: '72%' };

/** 卡片的边框：选中、走过、没走到 */
export function cardClass(state: { selected: boolean; run: string[] | null; id: string; start: boolean }) {
  const on = state.run?.includes(state.id);
  return cn(
    'flex items-center gap-3 rounded-xl border bg-card px-4 py-3 transition-[opacity,border-color] hover:border-primary-line',
    state.start ? 'border-primary-line' : 'border-border',
    (state.selected || on) && 'border-primary ring-1 ring-primary',
    on && 'bg-primary-soft',
    state.run && !on && 'opacity-45',
  );
}

export function StepNode({ id, data, selected }: NodeProps<CardNodeType>) {
  const t = useTranslations('Canvas');
  const { label } = useDescribe()(data);
  const { links, run, menu, phone, locked, connected, select, selected: open } = useEditor();
  const refresh = useUpdateNodeInternals();
  // 出口的数量变了，要重新量连线的位置
  useEffect(() => refresh(id), [id, data.kind, refresh]);
  const editing = !phone && !locked && !menu && open === id;
  return (
    <div
      className={cn('relative shadow-surface-sm', cardClass({ selected: Boolean(selected), run, id, start: data.kind === 'start' }), !connected.has(id) && 'border-dashed')}
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
    >
      {data.kind === 'start' ? null : <Handle type="target" position={Position.Left} />}
      <StepSummary id={id} data={data} />
      {outsOf(data.kind).map((out) => (
        <Fragment key={out}>
          <Handle type="source" id={out} position={Position.Right} style={{ top: OUT_TOP[out] }} />
          {nextOf(links, id, out) ? null : (
            <span data-out={`${id} ${out}`} className="pointer-events-none absolute left-full flex -translate-y-1/2 items-center gap-3.5 pl-4 has-[[role=menu]]:z-10" style={{ top: OUT_TOP[out] }}>
              {out === 'out' ? null : <BranchLabel from={id} out={out} />}
              <AddStep from={id} out={out} />
              <EmptyOut from={id} out={out} />
            </span>
          )}
        </Fragment>
      ))}
      <NodeToolbar isVisible={editing && data.kind !== 'start'} position={Position.Top} align="start" offset={12}>
        <StepToolbar id={id} data={data} />
      </NodeToolbar>
      <NodeToolbar isVisible={editing} position={Position.Bottom} align="start" offset={12}>
        <div
          data-reveal
          className={cn(FLOAT, 'nodrag nopan nowheel max-h-[min(35rem,62dvh)] w-[21.5rem] max-w-[calc(100vw-2.5rem)] cursor-default space-y-4 overflow-auto p-4')}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{data.kind === 'start' ? t('whenToStart') : label}</h2>
            <button type="button" className={cn(TOOL, '-my-1.5 -mr-1.5')} aria-label={t('close')} title={t('close')} onClick={() => select(null)}>
              <X className="size-4" aria-hidden />
            </button>
          </div>
          <StepFields key={`${id}-${data.kind}`} id={id} data={data} />
        </div>
      </NodeToolbar>
    </div>
  );
}

export function StepEdge({ id, source, target, selected, sourceHandleId, sourceX, sourceY, targetX, targetY }: EdgeProps) {
  const t = useTranslations('Canvas');
  const { run, over, locked, pickLink, unlink } = useEditor();
  const [path, x, y] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition: Position.Right, targetPosition: Position.Left });
  const at = run?.indexOf(source) ?? -1;
  const out = (sourceHandleId ?? 'out') as Out;
  const place = (px: number, py: number, shift = '-50%') => ({ transform: `translate(${shift},-50%) translate(${px}px,${py}px)` });
  return (
    <>
      <BaseEdge id={id} path={path} interactionWidth={24} data-on={at >= 0 && run![at + 1] === target} data-over={over === id || undefined} />
      <EdgeLabelRenderer>
        {/* 分支的说明靠近出口，加号靠近入口 */}
        {out === 'out' ? null : (
          <button
            type="button"
            tabIndex={-1}
            className="nodrag nopan pointer-events-auto absolute"
            style={place(sourceX + 12, sourceY, '0')}
            onClick={(e) => {
              e.stopPropagation();
              pickLink(source, out);
            }}
          >
            <BranchLabel from={source} out={out} />
          </button>
        )}
        <span className="pointer-events-auto absolute has-[[role=menu]]:z-10" style={out === 'out' ? place(x, y) : place(targetX - 26, targetY)}>
          <AddStep from={source} out={out} />
        </span>
        {selected && !locked ? (
          <button
            type="button"
            aria-label={t('unlink')}
            title={t('unlink')}
            className="nodrag nopan pointer-events-auto absolute grid size-6 place-items-center rounded-full border border-destructive bg-card text-destructive after:absolute after:-inset-1 hover:bg-destructive hover:text-destructive-foreground focus-visible:outline-2 focus-visible:outline-ring"
            style={out === 'out' ? place(x, y + 30) : place(targetX - 26, targetY + 30)}
            onClick={(e) => {
              e.stopPropagation();
              unlink(source, out);
            }}
          >
            <X className="size-4" aria-hidden />
          </button>
        ) : null}
      </EdgeLabelRenderer>
    </>
  );
}
