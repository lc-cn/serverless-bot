'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useReactFlow, useViewport } from '@xyflow/react';
import {
  ChevronDown,
  ChevronLeft,
  Hand,
  LayoutGrid,
  Lock,
  LockOpen,
  Maximize,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  Shapes,
  Undo2,
  WandSparkles,
  type LucideIcon,
} from 'lucide-react';
import type { StepKind } from '@/lib/canvas/graph';
import { cn } from '@/lib/shared/utils';
import { useEditor } from './editor-context';
import { GROUPS, KINDS } from './kinds';
import { BAR, TOOL } from './step-card';

export const DRAG_TYPE = 'application/x-canvas-step';

/** 左侧悬浮菜单：点一下加到选中的步骤后面，也可以拖到画布上 */
export function SideMenu({ onAdd, onTidy, onLibrary }: { onAdd: (kind: StepKind) => void; onTidy: () => void; onLibrary: () => void }) {
  const t = useTranslations('Canvas');
  const { kinds } = useEditor();
  const [open, setOpen] = useState(true);
  // 屏幕够高就全部列出来
  const [more, setMore] = useState(false);
  useEffect(() => setMore(window.innerHeight >= 960), []);
  if (!open) {
    return (
      <button
        type="button"
        className={cn(BAR, TOOL, 'absolute top-1/2 left-3.5 z-10 size-11 -translate-y-1/2')}
        aria-label={t('openMenu')}
        title={t('openMenu')}
        onClick={() => setOpen(true)}
      >
        <Shapes className="size-5" aria-hidden />
      </button>
    );
  }
  const item = 'flex min-h-9 pointer-coarse:min-h-11 w-full items-center gap-2 rounded-lg px-2.5 text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring';
  return (
    <aside className={cn(BAR, 'absolute top-1/2 left-3.5 z-10 max-h-[calc(100%-11rem)] w-44 -translate-y-1/2 overflow-auto p-2')} aria-label={t('addStep')}>
      <div className="flex items-center justify-between pl-2">
        <span className="text-sm font-semibold">{t('addStep')}</span>
        <button type="button" className={TOOL} aria-label={t('closeMenu')} title={t('closeMenu')} onClick={() => setOpen(false)}>
          <ChevronLeft className="size-4" aria-hidden />
        </button>
      </div>
      {GROUPS.map(({ key, kinds: all }) => {
        const shown = all.filter((kind) => kinds.includes(kind));
        const folded = key === 'more' && !more;
        return shown.length === 0 ? null : (
          <section key={key} className="space-y-1.5 border-b border-border py-2">
            {key === 'more' ? (
              <button type="button" className="flex min-h-7 w-full items-center gap-1 rounded-md px-2 text-[13px] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11" aria-expanded={more} onClick={() => setMore(!more)}>
                {t('group.more')} <ChevronDown className={cn('size-3.5 transition-transform', folded && '-rotate-90')} aria-hidden />
              </button>
            ) : (
              <h2 className="px-2 text-[13px] text-muted-foreground">{t(`group.${key}`)}</h2>
            )}
            {folded ? null : shown.map((kind) => {
              const { icon: Icon } = KINDS[kind];
              return (
                <button
                  key={kind}
                  type="button"
                  draggable
                  title={t(`kind.${kind}.hint`)}
                  className={cn(item, 'cursor-grab border border-border hover:border-primary-line hover:bg-primary-soft')}
                  onClick={() => onAdd(kind)}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(DRAG_TYPE, kind);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                >
                  <Icon className="size-4 shrink-0 text-brand" aria-hidden /> {t(`kind.${kind}.label`)}
                </button>
              );
            })}
          </section>
        );
      })}
      <section className="pt-2">
        <button type="button" className={cn(item, 'hover:bg-muted')} onClick={onTidy}>
          <WandSparkles className="size-4 text-muted-foreground" aria-hidden /> {t('tidy')}
        </button>
        <button type="button" className={cn(item, 'hover:bg-muted')} onClick={onLibrary}>
          <LayoutGrid className="size-4 text-muted-foreground" aria-hidden /> {t('library')}
        </button>
      </section>
    </aside>
  );
}

export type History = { undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean };

export function ViewTools({
  hand,
  setHand,
  setLocked,
  history,
  fit,
}: {
  hand: boolean;
  setHand: (hand: boolean) => void;
  setLocked: (locked: boolean) => void;
  history: History;
  fit: () => void;
}) {
  const t = useTranslations('Canvas');
  const { locked } = useEditor();
  const flow = useReactFlow();
  const { zoom } = useViewport();
  const tool = (label: string, Icon: LucideIcon, onClick: () => void, props: React.ComponentProps<'button'> = {}) => (
    <button type="button" className={TOOL} aria-label={label} title={label} onClick={onClick} {...props}>
      <Icon className="size-4" aria-hidden />
    </button>
  );
  const line = <span className="mx-1 h-5 w-px bg-border" />;
  return (
    <div className={cn(BAR, 'absolute bottom-3.5 left-3.5 z-10 flex items-center gap-0.5 p-1')} role="toolbar" aria-label={t('canvas')}>
      {tool(t('zoomOut'), Minus, () => void flow.zoomOut({ duration: 150 }))}
      <button type="button" className={cn(TOOL, 'min-w-14 tabular-nums')} title={t('zoomReset')} onClick={() => void flow.zoomTo(1, { duration: 200 })}>
        {Math.round(zoom * 100)}%
      </button>
      {tool(t('zoomIn'), Plus, () => void flow.zoomIn({ duration: 150 }))}
      {tool(t('fit'), Maximize, fit)}
      {line}
      {tool(t('hand'), Hand, () => setHand(true), { 'aria-pressed': hand })}
      {tool(t('marquee'), MousePointer2, () => setHand(false), { 'aria-pressed': !hand })}
      {line}
      {tool(t('undo'), Undo2, history.undo, { disabled: !history.canUndo })}
      {tool(t('redo'), Redo2, history.redo, { disabled: !history.canRedo })}
      {tool(t(locked ? 'unlock' : 'lock'), locked ? Lock : LockOpen, () => setLocked(!locked), { 'aria-pressed': locked })}
    </div>
  );
}
