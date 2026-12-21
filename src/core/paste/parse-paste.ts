import type { TimelineStore } from '../store/store.ts';

/** 内部剪贴板写进 text/plain 的标记，用来识别本工具复制的节点 */
export const NODE_CLIP_PREFIX = 'timeline-edit:node:' as const;

/** 大纲里允许的列表前缀：- * + 1. 1) 一、等 */
const BULLET_PREFIX_RE = /^[\s\u3000]*(?:[-*+]|\d+[.)]|[一二三四五六七八九十]+[、.])\s+/;

export interface OutlineRow {
  title: string;
  depth: number;
}

export interface OutlineTreeItem {
  title: string;
  depth: number;
  children: OutlineTreeItem[];
}

export type ClassifiedPaste =
  | { kind: 'nodes'; ids: string[] }
  | { kind: 'url'; url: string }
  | { kind: 'path'; path: string }
  | { kind: 'outline'; rows: OutlineRow[] }
  | { kind: 'text'; text: string }
  | { kind: 'none' };

export interface ApplyOutlineResult {
  rootNodeId: string | null;
  createdIds: string[];
  count: number;
}

export function encodeNodeClipMarker(ids: readonly string[]): string {
  return NODE_CLIP_PREFIX + ids.join(',');
}

export function decodeNodeClipMarker(text: string): string[] | null {
  if (typeof text !== 'string' || !text.startsWith(NODE_CLIP_PREFIX)) {
    return null;
  }
  return text
    .slice(NODE_CLIP_PREFIX.length)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 识别单个网址（支持裸域名自动补 https://，排除 Windows 盘符路径） */
export function asUrl(text: string): string | null {
  const trimmed = String(text ?? '').trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (/^https?:\/\/[^\s]+$/i.test(trimmed)) return trimmed;
  if (
    /^[\w-]+(\.[\w-]+)+(\/[^\s]*)?$/.test(trimmed) &&
    !/^[a-z]:\\/i.test(trimmed)
  ) {
    return `https://${trimmed}`;
  }
  return null;
}

/** 识别单个本地路径（Windows 盘符、UNC \\server\share、Unix 绝对路径） */
export function asPath(text: string): string | null {
  const trimmed = String(text ?? '').trim();
  if (!trimmed || /\n/.test(trimmed)) return null;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return trimmed;
  if (/^\\\\[\w.-]+\\/.test(trimmed)) return trimmed;
  if (/^\/(?:[\w.-]+\/)*[\w.-]+$/.test(trimmed) && trimmed.length > 1) return trimmed;
  return null;
}

/**
 * 把纯文本按缩进解析成归一化 depth 的大纲行列表。
 * 规则：Tab=4、半角空格=1、全角空格 \u3000=2；剥离 - / * / + / 1. / 1) / 一、等前缀。
 * 至少两级不同缩进，或至少 2 行带列表符号，才判定为大纲；否则返回 null。
 */
export function parseOutline(text: string): OutlineRow[] | null {
  const lines = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n');

  const rows: Array<{ indent: number; title: string; bullet: boolean }> = [];

  for (const line of lines) {
    if (!line.trim()) continue;
    let indent = 0;
    let i = 0;
    for (; i < line.length; i++) {
      const ch = line[i];
      if (ch === '\t') indent += 4;
      else if (ch === ' ') indent += 1;
      else if (ch === '\u3000') indent += 2;
      else break;
    }

    let rest = line.slice(i);
    const hadBullet = BULLET_PREFIX_RE.test(rest);
    if (hadBullet) {
      rest = rest.replace(BULLET_PREFIX_RE, '');
    }
    rows.push({ indent, title: rest.trim(), bullet: hadBullet });
  }

  if (rows.length === 0) return null;

  const indents = rows.map((r) => r.indent);
  const levels = Array.from(new Set(indents)).sort((a, b) => a - b);
  const hasNesting = levels.length >= 2;
  const bulletCount = rows.filter((r) => r.bullet).length;

  if (!hasNesting && bulletCount < 2) return null;

  return rows.map((row) => ({
    title: row.title,
    depth: levels.indexOf(row.indent),
  }));
}

/** 把扁平的大纲行列表转换为嵌套树（便于预览或其它调用方消费） */
export function buildOutlineTree(rows: readonly OutlineRow[]): OutlineTreeItem[] {
  const roots: OutlineTreeItem[] = [];
  const stack: OutlineTreeItem[] = [];

  for (const row of rows) {
    const depth = Math.max(0, Math.floor(row.depth));
    stack.length = Math.min(stack.length, depth);
    const node: OutlineTreeItem = {
      title: row.title,
      depth,
      children: [],
    };
    if (depth === 0 || stack.length === 0) {
      roots.push(node);
    } else {
      const parent = stack[depth - 1] ?? stack[stack.length - 1];
      if (parent) {
        parent.children.push(node);
      } else {
        roots.push(node);
      }
    }
    stack[depth] = node;
  }

  return roots;
}

/**
 * 纯函数分类粘贴文本。
 * 优先级：nodes -> url -> path -> outline -> text -> none
 */
export function classifyPasteText(plainText: string): ClassifiedPaste {
  const raw = typeof plainText === 'string' ? plainText : '';

  const nodeIds = decodeNodeClipMarker(raw);
  if (nodeIds !== null) {
    return { kind: 'nodes', ids: nodeIds };
  }

  const url = asUrl(raw);
  if (url !== null) {
    return { kind: 'url', url };
  }

  const path = asPath(raw);
  if (path !== null) {
    return { kind: 'path', path };
  }

  const outline = parseOutline(raw);
  if (outline !== null) {
    return { kind: 'outline', rows: outline };
  }

  if (raw.trim()) {
    return { kind: 'text', text: raw };
  }

  return { kind: 'none' };
}

/**
 * 把解析好的大纲项一步写入 store（单个撤销步「粘贴大纲」）。
 * 若 targetParentId 为 null，先在当前页未归类区新建宿主节点再挂接子节点，与旧版 paste.js 对齐。
 */
export function applyParsedOutlineToStore(
  store: Pick<TimelineStore, 'batch' | 'activePage' | 'addUnfiled' | 'addChild' | 'setField' | 'findNode'>,
  targetParentId: string | null,
  items: readonly OutlineRow[]
): ApplyOutlineResult {
  if (items.length === 0) {
    return { rootNodeId: null, createdIds: [], count: 0 };
  }

  if (targetParentId !== null && !store.findNode(targetParentId)) {
    return { rootNodeId: null, createdIds: [], count: 0 };
  }

  let effectiveRootId: string | null = targetParentId;
  const createdIds: string[] = [];
  const stack: string[] = [];

  store.batch('粘贴大纲', () => {
    if (effectiveRootId === null) {
      const pageId = store.activePage().id;
      effectiveRootId = store.addUnfiled(pageId);
    }
    if (!effectiveRootId) return;

    const hostId = effectiveRootId;
    for (const item of items) {
      const depth = Math.max(0, Math.floor(item.depth));
      stack.length = Math.min(stack.length, depth);
      const parentId = depth === 0 ? hostId : (stack[depth - 1] ?? hostId);

      const id = store.addChild(parentId);
      if (!id) continue;
      store.setField(id, 'title', item.title);
      createdIds.push(id);
      stack[depth] = id;
    }
  });

  return {
    rootNodeId: effectiveRootId,
    createdIds,
    count: createdIds.length,
  };
}
