import { uid } from '../utils/id.ts';
import { findAxis, findPage, nextPageTitle, subtreeIds } from '../model/tree.ts';
import type { Page, ProjectContent } from '../model/types.ts';
import { pruneLinksInDraft } from './links-assets.ts';

export function createPageRecord(content: Pick<ProjectContent, 'pages'>, title?: string, pageId = uid('pg')): Page {
  return {
    id: pageId,
    title: title && title.trim() ? title : nextPageTitle(content),
    axes: [{ id: uid('ax'), title: '主时间轴', nodes: [] }],
    unfiled: [],
  };
}

export function computeDeletePagePlan(
  content: ProjectContent,
  pageId: string
): { index: number; removedNodes: string[]; removedAxes: string[] } | null {
  if (content.pages.length <= 1) return null;
  const index = content.pages.findIndex((p) => p.id === pageId);
  if (index < 0) return null;
  const page = content.pages[index]!;

  const removedAxes = page.axes.map((a) => a.id);
  const removedNodes: string[] = [];
  const seen = new Set<string>();

  const collect = (roots: readonly string[]): void => {
    for (const rootId of roots) {
      for (const id of subtreeIds(content, rootId)) {
        if (!seen.has(id)) {
          seen.add(id);
          removedNodes.push(id);
        }
      }
    }
  };

  for (const ax of page.axes) {
    collect(ax.nodes);
  }
  collect(page.unfiled);

  return { index, removedNodes, removedAxes };
}

export function applyDeletePageDraft(
  draft: ProjectContent,
  index: number,
  removedNodes: readonly string[],
  removedAxes: readonly string[]
): void {
  draft.pages.splice(index, 1);
  for (const id of removedNodes) {
    delete draft.nodes[id];
  }
  pruneLinksInDraft(draft, removedNodes, removedAxes);
}

export function computeDeleteAxisPlan(
  content: ProjectContent,
  axisId: string
): { pageId: string; axisIndex: number; removedNodes: string[] } | null {
  const found = findAxis(content, axisId);
  if (!found || found.page.axes.length <= 1) return null;

  const removedNodes: string[] = [];
  const seen = new Set<string>();
  for (const rootId of found.axis.nodes) {
    for (const id of subtreeIds(content, rootId)) {
      if (!seen.has(id)) {
        seen.add(id);
        removedNodes.push(id);
      }
    }
  }
  return {
    pageId: found.page.id,
    axisIndex: found.index,
    removedNodes,
  };
}

export function applyDeleteAxisDraft(
  draft: ProjectContent,
  pageId: string,
  axisIndex: number,
  axisId: string,
  removedNodes: readonly string[]
): void {
  const page = findPage(draft, pageId);
  if (!page) return;
  page.axes.splice(axisIndex, 1);
  for (const id of removedNodes) {
    delete draft.nodes[id];
  }
  pruneLinksInDraft(draft, removedNodes, [axisId]);
}
