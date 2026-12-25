import { createContext, use } from 'react';
import type { Node } from '@xyflow/react';
import type { ReplyModel, ReplyVendor } from '@/components/bot/model-picker';
import type { CanvasLink, NodeData, Out, ProblemCode, StepKind } from '@/lib/canvas/graph';

export type CardNodeType = Node<NodeData, 'card'>;

export type EditorState = {
  bot: { id: string; platform: string; live?: boolean };
  nodes: CardNodeType[];
  links: CanvasLink[];
  kinds: StepKind[];
  problems: Map<string, ProblemCode>;
  /** 从开头能走到的节点 */
  connected: Set<string>;
  models: ReplyModel[];
  vendors: ReplyVendor[];
  canUseImages: boolean;
  addModel: (model: ReplyModel) => void;
  /** 试一试走过的节点，按顺序 */
  run: string[] | null;
  /** 拖着一步经过的那条线，松手就插进去 */
  over: string | null;
  selected: string | null;
  /** 正在选“加一步”的出口，写成 “节点 出口” */
  menu: string | null;
  setMenu: (menu: string | null) => void;
  phone: boolean;
  /** 手机上从上到下的列表 */
  asList: boolean;
  locked: boolean;
  select: (id: string | null) => void;
  insert: (from: string, out: Out, kind: StepKind) => void;
  remove: (ids: string[]) => void;
  /** 选中一条线，可以断开它 */
  pickLink: (from: string, out: Out) => void;
  /** 对调“说到了”和“没说到”两边 */
  swap: (id: string, patch?: Partial<NodeData>) => void;
  /** 能和它换位置的前一步（-1）或后一步（1） */
  neighbor: (id: string, by: -1 | 1) => string | undefined;
  move: (id: string, by: -1 | 1) => void;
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
