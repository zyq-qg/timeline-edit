import type {
  AssetMode,
  ConnectorStyleId,
  FORMAT,
  LinkType,
  VERSION,
  ViewOrientation,
} from '../constants.ts';

export interface ProjectMeta {
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ViewState {
  view: ViewOrientation;
  activePage: string;
  connector: ConnectorStyleId;
  /** 被折叠的节点 ID 映射（true 表示已折叠） */
  collapsed: Record<string, boolean>;
}

export interface Asset {
  name: string;
  mime: string;
  mode: AssetMode;
  path: string;
  file: string;
}

export interface MediaRef {
  asset: string;
  caption: string;
}

export interface LinkRef {
  type: LinkType;
  target: string;
  label: string;
}

export interface TimelineNode {
  id: string;
  title: string;
  body: string;
  time: string;
  color: string;
  media: MediaRef[];
  links: LinkRef[];
  children: string[];
}

export interface Axis {
  id: string;
  title: string;
  nodes: string[];
}

export interface Page {
  id: string;
  title: string;
  axes: Axis[];
  unfiled: string[];
}

/** 参与撤销栈、脏检查和三方合并的纯内容状态 */
export interface ProjectContent {
  meta: ProjectMeta;
  assets: Record<string, Asset>;
  pages: Page[];
  nodes: Record<string, TimelineNode>;
}

/** 完整的 v4 序列化项目结构 */
export interface Project extends ProjectContent {
  format: typeof FORMAT;
  version: typeof VERSION;
  viewState: ViewState;
}

export interface SelectionState {
  nodeId: string | null;
  nodeIds: string[];
  axisId: string | null;
}

export interface ClipboardData {
  roots: string[];
  nodes: Record<string, TimelineNode>;
  assets: Record<string, Asset>;
}

export type EditableNodeField = 'title' | 'body' | 'time' | 'color';

export interface StoreChangeInfo {
  label: string;
  origin: 'init' | 'action' | 'panel' | 'view' | 'select' | 'undo' | 'redo' | 'io';
  nodeId: string | null;
  field: string | null;
  transient: boolean;
  canUndo: boolean;
  canRedo: boolean;
  dirty: boolean;
  undoLabel: string;
  redoLabel: string;
}
