import { hasOwn, setOwn } from '../utils/format.ts';
import {
  buildDocOrderMap,
  canContain,
  containerList,
  createEmptyNode,
  findAxis,
  findNode,
  findPage,
  locateNode,
  subtreeIds,
  topmost,
} from '../model/tree.ts';
import type { ProjectContent } from '../model/types.ts';
import { pruneLinksInDraft } from './links-assets.ts';

export function insertNodeToAxisDraft(
  draft: ProjectContent,
  axisId: string,
  nodeId: string
): boolean {
  const found = findAxis(draft, axisId);
  if (!found) return false;
  const node = createEmptyNode(nodeId);
  setOwn(draft.nodes, nodeId, node);
  found.axis.nodes.push(nodeId);
  return true;
}

export function insertChildDraft(
  draft: ProjectContent,
  parentId: string,
  nodeId: string
): boolean {
  const parent = findNode(draft, parentId);
  if (!parent) return false;
  const node = createEmptyNode(nodeId);
  setOwn(draft.nodes, nodeId, node);
  parent.children.push(nodeId);
  return true;
}

export function insertSiblingDraft(
  draft: ProjectContent,
  refId: string,
  nodeId: string,
  before: boolean
): { ok: boolean; parentId: string | null } {
  const loc = locateNode(draft, refId);
  if (!loc) return { ok: false, parentId: null };
  const node = createEmptyNode(nodeId);
  setOwn(draft.nodes, nodeId, node);
  const insertAt = before ? loc.index : loc.index + 1;
  loc.list.splice(insertAt, 0, nodeId);
  return { ok: true, parentId: loc.parentId };
}

export function insertUnfiledDraft(
  draft: ProjectContent,
  pageId: string,
  nodeId: string
): boolean {
  const page = findPage(draft, pageId);
  if (!page) return false;
  const node = createEmptyNode(nodeId);
  setOwn(draft.nodes, nodeId, node);
  page.unfiled.push(nodeId);
  return true;
}

export function computeDeletePlan(
  content: ProjectContent,
  ids: readonly string[]
): { tops: string[]; removed: string[] } {
  const tops = topmost(content, ids);
  if (tops.length === 0) return { tops: [], removed: [] };
  const removed: string[] = [];
  const seen = new Set<string>();
  for (const top of tops) {
    for (const id of subtreeIds(content, top)) {
      if (!seen.has(id)) {
        seen.add(id);
        removed.push(id);
      }
    }
  }
  return { tops, removed };
}

export function applyDeleteNodesDraft(
  draft: ProjectContent,
  tops: readonly string[],
  removed: readonly string[]
): void {
  for (const top of tops) {
    const loc = locateNode(draft, top);
    if (loc) {
      loc.list.splice(loc.index, 1);
    }
  }
  const removedSet = new Set(removed);
  for (const id of removed) {
    delete draft.nodes[id];
  }
  pruneLinksInDraft(draft, removedSet, null);
}

export interface MovePlan {
  tops: string[];
  finalList: string[];
}

/** 预计算移动结果；若不合法或位置毫无变化则返回 null（不压撤销栈） */
export function computeMovePlan(
  content: ProjectContent,
  ids: readonly string[],
  containerId: string,
  index: number
): MovePlan | null {
  const tops = topmost(content, ids);
  if (tops.length === 0) return null;
  const target = containerList(content, containerId);
  if (!target || !canContain(content, containerId, tops)) return null;

  const orderMap = buildDocOrderMap(content);
  const sortedTops = [...tops].sort(
    (a, b) =>
      (orderMap.get(a) ?? Number.MAX_SAFE_INTEGER) -
      (orderMap.get(b) ?? Number.MAX_SAFE_INTEGER)
  );

  let to = Math.max(0, Math.min(index, target.length));
  const topSet = new Set(sortedTops);
  for (const id of sortedTops) {
    const at = target.indexOf(id);
    if (at >= 0 && at < to) {
      to--;
    }
  }

  const remaining = target.filter((id) => !topSet.has(id));
  const clampedTo = Math.max(0, Math.min(to, remaining.length));
  const finalList = [
    ...remaining.slice(0, clampedTo),
    ...sortedTops,
    ...remaining.slice(clampedTo),
  ];

  // 原位不动检测：同一容器且顺序完全未变
  if (
    finalList.length === target.length &&
    finalList.every((id, idx) => id === target[idx])
  ) {
    return null;
  }

  return { tops: sortedTops, finalList };
}

export function applyMoveNodesDraft(
  draft: ProjectContent,
  tops: readonly string[],
  containerId: string
  , finalList: readonly string[]
): void {
  const topSet = new Set(tops);
  // 先从所有旧父容器摘除
  for (const id of tops) {
    const loc = locateNode(draft, id);
    if (loc) {
      loc.list.splice(loc.index, 1);
    }
  }
  const target = containerList(draft, containerId);
  if (!target) return;
  target.splice(0, target.length, ...finalList.filter((id) => hasOwn(draft.nodes, id) || topSet.has(id)));
}
