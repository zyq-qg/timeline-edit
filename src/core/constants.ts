export const FORMAT = 'timeline-edit' as const;
export const VERSION = 4 as const;

export const UNDO_LIMIT = 100;
export const COALESCE_MS = 500;
export const MAX_EMBED_BYTES = 200 * 1024 * 1024;

export const CONFIRM_DELETE_OVER = 5;
export const DRAFT_DEBOUNCE_MS = 1000;
export const TOAST_MS = 3200;
export const UNDO_TOAST_MS = 6000;
export const WRITEBACK_TOAST_MS = 12000;

export const BRANCH_COLORS = [
  '#e8837e', // 珊瑚红
  '#f0a86a', // 杏橙
  '#f1cf7a', // 鹅黄
  '#8fc7a4', // 薄荷绿
  '#7fb4d6', // 天蓝
  '#b49bd4', // 淡紫
  '#e59bb8', // 粉
  '#9fc3c0', // 青灰
] as const;

export type BranchColor = (typeof BRANCH_COLORS)[number];

export const COLOR_CHOICES = ['', ...BRANCH_COLORS] as const;

export const CONNECTOR_STYLES = [
  { id: 'curve', label: '曲线' },
  { id: 'rounded', label: '圆角折线' },
  { id: 'orthogonal', label: '直角折线' },
  { id: 'straight', label: '斜线' },
] as const;

export type ConnectorStyleId = (typeof CONNECTOR_STYLES)[number]['id'];
export const DEFAULT_CONNECTOR: ConnectorStyleId = 'curve';

export const LINK_TYPES = ['web', 'node', 'axis', 'file'] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export type ViewOrientation = 'vertical' | 'horizontal';
export type AssetMode = 'embed' | 'path';
export type MediaKind = 'image' | 'video' | 'audio' | 'other';

export const PICKER_ID_PROJECT = 'timeline-edit-project';
export const PICKER_ID_WORKSPACE = 'timeline-edit-workspace';
