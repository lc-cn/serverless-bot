import { createContext, use } from 'react';
import type { Node } from '@xyflow/react';
import type { ReplyModel, ReplyVendor } from '@/components/bot/model-picker';
import type { CanvasLink, NodeData, Out, ProblemCode, StepKind } from '@/lib/canvas/graph';

export type CardNodeType = Node<NodeData, 'card'>;

export type EditorState = {
  bot: { id: string; platform: string };
  nodes: CardNodeType[];
  links: CanvasLink[];
  kinds: StepKind[];
  problems: Map<string, ProblemCode>;
  /** 从开头能走到的节点 */
  connected: Set<string>;
  models: ReplyModel[];
  vendors: ReplyVendor[];
  addModel: (model: ReplyModel) => void;
  /** 试一试走过的节点，按顺序 */
  run: string[] | null;
  selected: string | null;
  /** 正在选“加一步”的出口，写成 “节点 出口” */
  menu: string | null;
  setMenu: (menu: string | null) => void;
  phone: boolean;
  locked: boolean;
  select: (id: string | null) => void;
  insert: (from: string, out: Out, kind: StepKind) => void;
  remove: (ids: string[]) => void;
  unlink: (from: string, out: Out) => void;
  convert: (id: string, kind: StepKind) => void;
  edit: (id: string, patch: Partial<NodeData>) => void;
};

export const EditorContext = createContext<EditorState | null>(null);
export function useEditor(): EditorState {
  const editor = use(EditorContext);
  if (!editor) throw new Error('useEditor must be used inside the canvas editor');
  return editor;
}
