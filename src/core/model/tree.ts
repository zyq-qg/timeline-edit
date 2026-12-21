import { DEFAULT_CONNECTOR, FORMAT, VERSION } from '../constants.ts';
import { cnNum, hasOwn } from '../utils/format.ts';
import { uid } from '../utils/id.ts';
import type { Axis, Page, Project, ProjectContent, TimelineNode } from './types.ts';

const MAX_TRAVERSAL_STEPS = 200_000;

export function emptyProject(nowIso?: string): Project {
  const now = nowIso || new Date().toISOString();
  const pageId = uid('pg');
  const axisId = uid('ax');
  return {
    format: FORMAT,
    version: VERSION,
    meta: {
      title: '未命名项目',
      createdAt: now,
      updatedAt: now,
    },
    viewState: {
      view: 'vertical',
      activePage: pageId,
      connector: DEFAULT_CONNECTOR,
      collapsed: {},
    },
    assets: {},
    pages: [
      {
        id: pageId,
        title: '页面一',
        axes: [{ id: axisId, title: '主时间轴', nodes: [] }],
        unfiled: [],
      },
    ],
    nodes: {},
  };
}

export function createEmptyNode(id = uid('nd')): TimelineNode {
  return {
    id,
    title: '',
    body: '',
    time: '',
    color: '',
    media: [],
    links: [],
    children: [],
  };
}

export function findPage(content: Pick<ProjectContent, 'pages'>, pageId: string | null | undefined): Page | null {
  if (!pageId) return null;
  return content.pages.find((p) => p.id === pageId) ?? null;
}

export interface FoundAxis {
  page: Page;
  axis: Axis;
  index: number;
}

export function findAxis(content: Pick<ProjectContent, 'pages'>, axisId: string | null | undefined): FoundAxis | null {
  if (!axisId) return null;
  for (const page of content.pages) {
    for (let i = 0; i < page.axes.length; i++) {
      const axis = page.axes[i];
      if (axis && axis.id === axisId) {
        return { page, axis, index: i };
      }
    }
  }
  return null;
}

export function findNode(
  content: Pick<ProjectContent, 'nodes'>,
  nodeId: string | null | undefined
): TimelineNode | null {
  if (!nodeId || !hasOwn(content.nodes, nodeId)) return null;
  return content.nodes[nodeId] ?? null;
}

export interface NodeLocation {
  list: string[];
  index: number;
  parentId: string | null;
  axisId: string | null;
  pageId: string;
  unfiled: boolean;
}

/** 显式栈定位节点所在的父列表、下标、所属轴或未归类区 */
export function locateNode(
  content: Pick<ProjectContent, 'pages' | 'nodes'>,
  targetId: string | null | undefined
): NodeLocation | null {
  if (!targetId || !hasOwn(content.nodes, targetId)) return null;

  type Frame = {
    list: string[];
    parentId: string | null;
    axisId: string | null;
    pageId: string;
    unfiled: boolean;
  };

  for (const page of content.pages) {
    const stack: Frame[] = [];
    for (let i = page.axes.length - 1; i >= 0; i--) {
      const ax = page.axes[i];
      if (ax) {
        stack.push({
          list: ax.nodes,
          parentId: null,
          axisId: ax.id,
          pageId: page.id,
          unfiled: false,
        });
      }
    }
    stack.push({
      list: page.unfiled,
      parentId: null,
      axisId: null,
      pageId: page.id,
      unfiled: true,
    });

    let steps = 0;
    while (stack.length > 0 && steps++ < MAX_TRAVERSAL_STEPS) {
      const frame = stack.pop()!;
      const idx = frame.list.indexOf(targetId);
      if (idx >= 0) {
        return {
          list: frame.list,
          index: idx,
          parentId: frame.parentId,
          axisId: frame.axisId,
          pageId: frame.pageId,
          unfiled: frame.unfiled,
        };
      }
      for (let i = frame.list.length - 1; i >= 0; i--) {
        const childId = frame.list[i];
        if (!childId || !hasOwn(content.nodes, childId)) continue;
        const childNode = content.nodes[childId];
        if (childNode && childNode.children.length > 0) {
          stack.push({
            list: childNode.children,
            parentId: childId,
            axisId: frame.axisId,
            pageId: frame.pageId,
            unfiled: frame.unfiled,
          });
        }
      }
    }
  }
  return null;
}

export function unfiledContainerId(pageId: string): string {
  return `unfiled:${pageId}`;
}

export function containerList(
  content: Pick<ProjectContent, 'pages' | 'nodes'>,
  containerId: string | null | undefined
): string[] | null {
  if (!containerId) return null;
  if (containerId.startsWith('unfiled:')) {
    const pageId = containerId.slice('unfiled:'.length);
    const page = findPage(content, pageId);
    return page ? page.unfiled : null;
  }
  const ax = findAxis(content, containerId);
  if (ax) return ax.axis.nodes;
  const node = findNode(content, containerId);
  return node ? node.children : null;
}

/** 显式栈先序遍历，返回 [nodeId, ...所有后代] */
export function subtreeIds(
  content: Pick<ProjectContent, 'nodes'>,
  rootId: string
): string[] {
  if (!hasOwn(content.nodes, rootId)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  const stack: string[] = [rootId];
  let steps = 0;

  while (stack.length > 0 && steps++ < MAX_TRAVERSAL_STEPS) {
    const id = stack.pop()!;
    if (seen.has(id) || !hasOwn(content.nodes, id)) continue;
    seen.add(id);
    result.push(id);
    const node = content.nodes[id];
    if (node) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        const cid = node.children[i];
        if (cid) stack.push(cid);
      }
    }
  }
  return result;
}

/** 判断 nodeId 是否等于 ancestorId 或位于 ancestorId 的子树内（显式栈） */
export function isInside(
  content: Pick<ProjectContent, 'nodes'>,
  nodeId: string,
  ancestorId: string
): boolean {
  if (nodeId === ancestorId) return true;
  if (!hasOwn(content.nodes, ancestorId) || !hasOwn(content.nodes, nodeId)) return false;
  const seen = new Set<string>();
  const stack: string[] = [ancestorId];
  let steps = 0;

  while (stack.length > 0 && steps++ < MAX_TRAVERSAL_STEPS) {
    const cur = stack.pop()!;
    if (cur === nodeId) return true;
    if (seen.has(cur) || !hasOwn(content.nodes, cur)) continue;
    seen.add(cur);
    const node = content.nodes[cur];
    if (node) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        const cid = node.children[i];
        if (cid) stack.push(cid);
      }
    }
  }
  return false;
}

/** 返回指定页面按显示顺序（各轴先序 -> 未归类先序）排好的全部节点 ID */
export function pageOrder(
  content: Pick<ProjectContent, 'pages' | 'nodes'>,
  pageId: string
): string[] {
  const page = findPage(content, pageId);
  if (!page) return [];
  const order: string[] = [];
  const pushRoots = (roots: string[]): void => {
    const stack: string[] = [];
    for (let i = roots.length - 1; i >= 0; i--) {
      const r = roots[i];
      if (r) stack.push(r);
    }
    let steps = 0;
    while (stack.length > 0 && steps++ < MAX_TRAVERSAL_STEPS) {
      const id = stack.pop()!;
      const node = findNode(content, id);
      if (!node) continue;
      order.push(id);
      for (let i = node.children.length - 1; i >= 0; i--) {
        const cid = node.children[i];
        if (cid) stack.push(cid);
      }
    }
  };

  for (const axis of page.axes) {
    pushRoots(axis.nodes);
  }
  pushRoots(page.unfiled);
  return order;
}

/** 返回全项目文档显示顺序映射表（用于批量排序稳定比较） */
export function buildDocOrderMap(content: Pick<ProjectContent, 'pages' | 'nodes'>): Map<string, number> {
  const map = new Map<string, number>();
  let cursor = 0;
  for (const page of content.pages) {
    const ids = pageOrder(content, page.id);
    for (const id of ids) {
      if (!map.has(id)) {
        map.set(id, cursor++);
      }
    }
  }
  return map;
}

export function docOrder(content: Pick<ProjectContent, 'pages' | 'nodes'>, nodeId: string): number {
  let cursor = 0;
  for (const page of content.pages) {
    const ids = pageOrder(content, page.id);
    for (const id of ids) {
      if (id === nodeId) return cursor;
      cursor++;
    }
  }
  return Number.MAX_SAFE_INTEGER;
}

/** 过滤不存在的节点并剔除祖先已在列表中的后代节点（保留去重后的最外层节点） */
export function topmost(
  content: Pick<ProjectContent, 'nodes'>,
  ids: readonly string[]
): string[] {
  const valid: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (id && hasOwn(content.nodes, id) && !seen.has(id)) {
      seen.add(id);
      valid.push(id);
    }
  }
  if (valid.length <= 1) return valid;

  // 收集每个候选节点的所有严格后代（不含自身），O(子树规模) 一次性过滤
  const descendants = new Set<string>();
  for (const id of valid) {
    if (descendants.has(id)) continue;
    const sub = subtreeIds(content, id);
    for (let i = 1; i < sub.length; i++) {
      const desc = sub[i];
      if (desc) descendants.add(desc);
    }
  }
  return valid.filter((id) => !descendants.has(id));
}

export function canContain(
  content: Pick<ProjectContent, 'pages' | 'nodes'>,
  containerId: string,
  ids: readonly string[]
): boolean {
  if (!containerList(content, containerId)) return false;
  // 若目标容器本身是一个节点，则被移动的任何节点都不能是该容器自身或其祖先
  if (hasOwn(content.nodes, containerId)) {
    for (const id of ids) {
      if (isInside(content, containerId, id)) return false;
    }
  }
  return true;
}

export function assetUsage(content: Pick<ProjectContent, 'nodes'>, assetId: string): number {
  let count = 0;
  for (const id of Object.keys(content.nodes)) {
    const node = content.nodes[id];
    if (!node) continue;
    for (const m of node.media) {
      if (m.asset === assetId) count++;
    }
  }
  return count;
}

/** 新建页面默认名称：按中文数字从 1 起找第一个未被占用的「页面X」 */
export function nextPageTitle(content: Pick<ProjectContent, 'pages'>): string {
  const used = new Set(content.pages.map((p) => p.title));
  for (let n = 1; n <= 999; n++) {
    const candidate = `页面${cnNum(n)}`;
    if (!used.has(candidate)) return candidate;
  }
  return `页面${content.pages.length + 1}`;
}

/** 判断项目是否仍处于未编辑的初始空白页状态（用于 Markdown 导入直接替换空白页） */
export function isInitialBlankProject(content: ProjectContent): boolean {
  if (Object.keys(content.nodes).length > 0) return false;
  if (Object.keys(content.assets).length > 0) return false;
  if (content.pages.length !== 1) return false;
  const page = content.pages[0];
  if (!page || page.title !== '页面一' || page.unfiled.length > 0) return false;
  if (page.axes.length !== 1) return false;
  const axis = page.axes[0];
  if (!axis || axis.title !== '主时间轴' || axis.nodes.length > 0) return false;
  return true;
}
