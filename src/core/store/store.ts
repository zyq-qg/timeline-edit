import {
  applyPatches,
  enablePatches,
  freeze,
  produceWithPatches,
  type Patch,
} from 'immer';
import {
  COALESCE_MS,
  FORMAT,
  UNDO_LIMIT,
  VERSION,
  type ConnectorStyleId,
  type ViewOrientation,
} from '../constants.ts';
import { bus } from '../utils/bus.ts';
import { connectorStyle } from '../utils/color.ts';
import { hasOwn, setOwn } from '../utils/format.ts';
import { uid } from '../utils/id.ts';
import { normalizeProject } from '../model/schema.ts';
import {
  assetUsage,
  canContain,
  containerList,
  docOrder,
  emptyProject,
  findAxis,
  findNode,
  findPage,
  isInitialBlankProject,
  isInside,
  locateNode,
  nextPageTitle,
  pageOrder,
  subtreeIds,
  topmost,
  unfiledContainerId,
  type FoundAxis,
  type NodeLocation,
} from '../model/tree.ts';
import type {
  ClipboardData,
  EditableNodeField,
  LinkRef,
  Page,
  Project,
  ProjectContent,
  SelectionState,
  StoreChangeInfo,
  TimelineNode,
  ViewState,
} from '../model/types.ts';
import {
  applyDuplicateDraft,
  applyPasteToDraft,
  extractClipboardData,
  type PasteResult,
  type PasteTarget,
} from '../ops/clipboard.ts';
import {
  applyAddAsset,
  applyEmbedPathAssets,
  applyRemoveMedia,
  linkIsValid,
  prepareAddAsset,
  pruneLinksInDraft,
  type AddAssetInput,
  type AddAssetResult,
} from '../ops/links-assets.ts';
import {
  applyDeleteNodesDraft,
  applyMoveNodesDraft,
  computeDeletePlan,
  computeMovePlan,
  insertChildDraft,
  insertNodeToAxisDraft,
  insertSiblingDraft,
  insertUnfiledDraft,
} from '../ops/nodes.ts';
import {
  applyDeleteAxisDraft,
  applyDeletePageDraft,
  computeDeleteAxisPlan,
  computeDeletePagePlan,
  createPageRecord,
} from '../ops/pages-axes.ts';

enablePatches();

interface UndoEntry {
  label: string;
  patches: Patch[];
  inversePatches: Patch[];
  beforeRev: number;
  afterRev: number;
  beforeSelection: SelectionState;
  afterSelection: SelectionState;
}

export interface CommitOptions {
  coalesce?: string | null;
  origin?: StoreChangeInfo['origin'];
  nodeId?: string | null;
  field?: string | null;
}

export interface LoadOptions {
  unsaved?: boolean;
  savedAt?: string;
  savedKind?: '' | 'file' | 'draft';
}

export interface SerializeOptions {
  prune?: boolean;
}

function cloneSelection(sel: SelectionState): SelectionState {
  return {
    nodeId: sel.nodeId,
    nodeIds: [...sel.nodeIds],
    axisId: sel.axisId,
  };
}

function extractContent(project: Project): ProjectContent {
  return freeze(
    {
      meta: structuredClone(project.meta),
      assets: structuredClone(project.assets),
      pages: structuredClone(project.pages),
      nodes: structuredClone(project.nodes),
    },
    true
  );
}

function cloneViewState(vs: ViewState): ViewState {
  return {
    view: vs.view,
    activePage: vs.activePage,
    connector: vs.connector,
    collapsed: { ...vs.collapsed },
  };
}

export function createStore() {
  const initial = emptyProject();
  let content: ProjectContent = extractContent(initial);
  let viewState: ViewState = cloneViewState(initial.viewState);
  let selection: SelectionState = { nodeId: null, nodeIds: [], axisId: null };
  let clipboard: ClipboardData | null = null;

  const undoStack: UndoEntry[] = [];
  const redoStack: UndoEntry[] = [];

  let nextRev = 1;
  let currentRev = 0;
  let savedRev = 0;

  let lastCoalesceKey: string | null = null;
  let lastCoalesceTime = 0;

  let lastSavedAt = '';
  let lastSavedKind: '' | 'file' | 'draft' = '';

  // 嵌套 batch 支持
  let batchDepth = 0;
  let batchLabel = '';
  let batchPatches: Patch[] = [];
  let batchInversePatches: Patch[] = [];
  let batchBeforeRev = 0;
  let batchBeforeSelection: SelectionState | null = null;

  const listeners = new Set<(info: StoreChangeInfo) => void>();

  function getProject(): Project {
    return {
      format: FORMAT,
      version: VERSION,
      meta: content.meta,
      viewState,
      assets: content.assets,
      pages: content.pages,
      nodes: content.nodes,
    };
  }

  function isDirty(): boolean {
    return currentRev !== savedRev;
  }

  function sanitizeViewAndSelection(): void {
    // 1. activePage 兜底
    if (!content.pages.some((p) => p.id === viewState.activePage)) {
      viewState.activePage = content.pages[0]?.id ?? '';
    }
    // 2. 清理不存在或已无子节点的折叠标记
    for (const id of Object.keys(viewState.collapsed)) {
      if (!hasOwn(content.nodes, id) || content.nodes[id]!.children.length === 0) {
        delete viewState.collapsed[id];
      }
    }
    // 3. 清理失效选中项
    selection.nodeIds = selection.nodeIds.filter((id) => hasOwn(content.nodes, id));
    if (selection.nodeId && !hasOwn(content.nodes, selection.nodeId)) {
      selection.nodeId = selection.nodeIds[0] ?? null;
    }
    if (selection.nodeId && !selection.nodeIds.includes(selection.nodeId)) {
      selection.nodeIds = [selection.nodeId];
    }
    if (selection.axisId && !findAxis(content, selection.axisId)) {
      selection.axisId = null;
    }
  }

  function emit(partial: Partial<StoreChangeInfo>): void {
    const payload: StoreChangeInfo = {
      label: partial.label ?? '',
      origin: partial.origin ?? 'action',
      nodeId: partial.nodeId ?? null,
      field: partial.field ?? null,
      transient: partial.transient === true,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
      dirty: isDirty(),
      undoLabel: undoStack.length > 0 ? (undoStack[undoStack.length - 1]?.label ?? '') : '',
      redoLabel: redoStack.length > 0 ? (redoStack[redoStack.length - 1]?.label ?? '') : '',
    };
    for (const fn of listeners) {
      try {
        fn(payload);
      } catch (err) {
        console.error(err);
      }
    }
  }

  function pushUndoEntry(entry: UndoEntry): void {
    undoStack.push(entry);
    while (undoStack.length > UNDO_LIMIT) {
      const oldest = undoStack[0]!;
      if (oldest.beforeRev === savedRev && undoStack.length >= 2) {
        // oldest.beforeRev 正是当前保存点：将 oldest 与次旧项合并，永不丢失回到保存点的补丁链
        const second = undoStack[1]!;
        const merged: UndoEntry = {
          label: second.label,
          patches: [...oldest.patches, ...second.patches],
          inversePatches: [...second.inversePatches, ...oldest.inversePatches],
          beforeRev: oldest.beforeRev,
          afterRev: second.afterRev,
          beforeSelection: oldest.beforeSelection,
          afterSelection: second.afterSelection,
        };
        undoStack.splice(0, 2, merged);
      } else {
        undoStack.shift();
      }
    }
  }

  /**
   * 所有内容变更的唯一入口。使用 Immer produceWithPatches 生成增量正反向补丁。
   */
  function commit(
    label: string,
    mutate: (draft: ProjectContent) => void,
    opts?: CommitOptions
  ): boolean {
    const beforeSel = cloneSelection(selection);
    const beforeRev = currentRev;

    const [nextContent, patches, inversePatches] = produceWithPatches(content, (draft) => {
      mutate(draft);
      // 只有实际产生了内容修改时才更新 updatedAt，防止空操作留下伪补丁
    });

    if (patches.length === 0) {
      return false;
    }

    // 注入 updatedAt 补丁（放进同一组补丁中，使得全部撤销后 updatedAt 也精确还原为起点）
    const nowIso = new Date().toISOString();
    const [withTimestamp, tsPatches, tsInverse] = produceWithPatches(nextContent, (draft) => {
      draft.meta.updatedAt = nowIso;
    });

    const fullPatches = [...patches, ...tsPatches];
    const fullInverse = [...tsInverse, ...inversePatches];

    content = withTimestamp;
    currentRev = nextRev++;
    sanitizeViewAndSelection();

    if (batchDepth > 0) {
      if (!batchLabel) batchLabel = label;
      batchPatches.push(...fullPatches);
      batchInversePatches = [...fullInverse, ...batchInversePatches];
      return true;
    }

    const now = Date.now();
    const coalesce = opts?.coalesce ?? null;
    const canMerge =
      coalesce !== null &&
      coalesce === lastCoalesceKey &&
      now - lastCoalesceTime < COALESCE_MS &&
      undoStack.length > 0;

    if (canMerge) {
      const top = undoStack[undoStack.length - 1]!;
      top.patches.push(...fullPatches);
      top.inversePatches = [...fullInverse, ...top.inversePatches];
      top.afterRev = currentRev;
      top.afterSelection = cloneSelection(selection);
    } else {
      pushUndoEntry({
        label,
        patches: fullPatches,
        inversePatches: fullInverse,
        beforeRev,
        afterRev: currentRev,
        beforeSelection: beforeSel,
        afterSelection: cloneSelection(selection),
      });
    }

    lastCoalesceKey = coalesce;
    lastCoalesceTime = now;
    redoStack.length = 0;

    emit({
      label,
      origin: opts?.origin ?? 'action',
      nodeId: opts?.nodeId ?? null,
      field: opts?.field ?? null,
      transient: false,
    });
    return true;
  }

  function batch<T>(label: string, fn: () => T): T {
    if (batchDepth === 0) {
      batchLabel = label || '批量修改';
      batchPatches = [];
      batchInversePatches = [];
      batchBeforeRev = currentRev;
      batchBeforeSelection = cloneSelection(selection);
      lastCoalesceKey = null;
    }
    batchDepth++;
    try {
      return fn();
    } finally {
      batchDepth--;
      if (batchDepth === 0) {
        const finalLabel = batchLabel || '批量修改';
        if (batchPatches.length > 0 && batchBeforeSelection) {
          pushUndoEntry({
            label: finalLabel,
            patches: batchPatches,
            inversePatches: batchInversePatches,
            beforeRev: batchBeforeRev,
            afterRev: currentRev,
            beforeSelection: batchBeforeSelection,
            afterSelection: cloneSelection(selection),
          });
          redoStack.length = 0;
          lastCoalesceKey = null;
          emit({ label: finalLabel, origin: 'action', transient: false });
        }
        batchPatches = [];
        batchInversePatches = [];
        batchBeforeSelection = null;
        batchLabel = '';
      }
    }
  }

  function emitFocusNodeAsync(nodeId: string): void {
    setTimeout(() => {
      bus.emit('focus-node', { nodeId });
    }, 0);
  }

  /* ---------------- 节点操作 ---------------- */

  function selectSingleNodeInternal(nodeId: string): void {
    selection = { nodeId, nodeIds: [nodeId], axisId: null };
  }

  function expandNodeInView(nodeId: string | null): void {
    if (nodeId && viewState.collapsed[nodeId]) {
      delete viewState.collapsed[nodeId];
    }
  }

  function addNodeToAxis(axisId: string): string | null {
    if (!findAxis(content, axisId)) return null;
    const nodeId = uid('nd');
    commit('新增节点', (draft) => {
      insertNodeToAxisDraft(draft, axisId, nodeId);
      selectSingleNodeInternal(nodeId);
    });
    emitFocusNodeAsync(nodeId);
    return nodeId;
  }

  function addChild(parentId: string): string | null {
    if (!findNode(content, parentId)) return null;
    const nodeId = uid('nd');
    expandNodeInView(parentId);
    commit('新增子节点', (draft) => {
      insertChildDraft(draft, parentId, nodeId);
      selectSingleNodeInternal(nodeId);
    });
    emitFocusNodeAsync(nodeId);
    return nodeId;
  }

  function addSibling(refId: string): string | null {
    const loc = locateNode(content, refId);
    if (!loc) return null;
    const nodeId = uid('nd');
    expandNodeInView(loc.parentId);
    commit('新增节点', (draft) => {
      insertSiblingDraft(draft, refId, nodeId, false);
      selectSingleNodeInternal(nodeId);
    });
    emitFocusNodeAsync(nodeId);
    return nodeId;
  }

  function addSiblingBefore(refId: string): string | null {
    const loc = locateNode(content, refId);
    if (!loc) return null;
    const nodeId = uid('nd');
    expandNodeInView(loc.parentId);
    commit('新增节点', (draft) => {
      insertSiblingDraft(draft, refId, nodeId, true);
      selectSingleNodeInternal(nodeId);
    });
    emitFocusNodeAsync(nodeId);
    return nodeId;
  }

  function addUnfiled(pageId?: string): string | null {
    const targetPageId = pageId || activePage().id;
    if (!findPage(content, targetPageId)) return null;
    const nodeId = uid('nd');
    commit(
      '新增节点',
      (draft) => {
        insertUnfiledDraft(draft, targetPageId, nodeId);
        selectSingleNodeInternal(nodeId);
      },
      { nodeId }
    );
    emitFocusNodeAsync(nodeId);
    return nodeId;
  }

  function deleteNodes(ids: readonly string[]): number {
    const { tops, removed } = computeDeletePlan(content, ids);
    if (tops.length === 0) return 0;
    const label = tops.length === 1 ? '删除节点' : `删除 ${tops.length} 个节点`;
    const removedSet = new Set(removed);
    commit(label, (draft) => {
      applyDeleteNodesDraft(draft, tops, removed);
      const remainingSel = selection.nodeIds.filter((id) => !removedSet.has(id));
      selection = {
        nodeId: remainingSel[0] ?? null,
        nodeIds: remainingSel,
        axisId: null,
      };
    });
    return removed.length;
  }

  function deleteNode(nodeId: string): boolean {
    return deleteNodes([nodeId]) > 0;
  }

  function moveNodes(ids: readonly string[], containerId: string, index: number): boolean {
    const plan = computeMovePlan(content, ids, containerId, index);
    if (!plan) return false;
    if (hasOwn(content.nodes, containerId)) {
      expandNodeInView(containerId);
    }
    commit('移动节点', (draft) => {
      applyMoveNodesDraft(draft, plan.tops, containerId, plan.finalList);
      selection = {
        nodeId: plan.tops[0] ?? null,
        nodeIds: [...plan.tops],
        axisId: null,
      };
    });
    return true;
  }

  function moveNode(nodeId: string, containerId: string, index: number): boolean {
    return moveNodes([nodeId], containerId, index);
  }

  const FIELD_LABELS: Record<EditableNodeField, string> = {
    title: '修改标题',
    body: '修改正文',
    time: '修改时刻',
    color: '修改标记色',
  };

  function setField(
    nodeId: string,
    key: EditableNodeField,
    value: string,
    origin: StoreChangeInfo['origin'] = 'panel'
  ): boolean {
    const node = findNode(content, nodeId);
    if (!node || node[key] === value) return false;
    const label = FIELD_LABELS[key] || '修改节点';
    return commit(
      label,
      (draft) => {
        const target = draft.nodes[nodeId];
        if (target) target[key] = value;
      },
      {
        coalesce: `${key}:${nodeId}`,
        origin,
        nodeId,
        field: key,
      }
    );
  }

  function setColorForNodes(ids: readonly string[], color: string): number {
    const targets = ids.filter((id) => {
      const n = findNode(content, id);
      return Boolean(n && n.color !== color);
    });
    if (targets.length === 0) return 0;
    commit(`修改 ${targets.length} 个节点的标记色`, (draft) => {
      for (const id of targets) {
        const n = draft.nodes[id];
        if (n) n.color = color;
      }
    });
    return targets.length;
  }

  /* ---------------- 媒体与链接 ---------------- */

  function addAsset(info: AddAssetInput, nodeId?: string | null): AddAssetResult {
    const prep = prepareAddAsset(content, info, nodeId);
    if (prep.changed) {
      commit(prep.label, (draft) => {
        applyAddAsset(draft, info, prep.id, nodeId);
      });
    }
    return {
      id: prep.id,
      overSize: prep.overSize,
      reused: prep.reused,
      changed: prep.changed,
    };
  }

  function removeMedia(nodeId: string, index: number): boolean {
    const node = findNode(content, nodeId);
    if (!node || index < 0 || index >= node.media.length) return false;
    return commit('移除媒体', (draft) => {
      applyRemoveMedia(draft, nodeId, index);
    });
  }

  function setMediaCaption(
    nodeId: string,
    index: number,
    caption: string,
    origin: StoreChangeInfo['origin'] = 'panel'
  ): boolean {
    const node = findNode(content, nodeId);
    const item = node?.media[index];
    if (!item || item.caption === caption) return false;
    return commit(
      '修改媒体说明',
      (draft) => {
        const target = draft.nodes[nodeId]?.media[index];
        if (target) target.caption = caption;
      },
      {
        coalesce: `caption:${nodeId}:${index}`,
        origin,
        nodeId,
        field: `media:${index}`,
      }
    );
  }

  function embedPathAssets(ids: readonly string[]): number {
    const valid = ids.filter((id) => hasOwn(content.assets, id) && content.assets[id]!.mode === 'path');
    if (valid.length === 0) return 0;
    commit('把路径素材嵌入项目', (draft) => {
      applyEmbedPathAssets(draft, valid);
    });
    return valid.length;
  }

  function addLink(nodeId: string, link: LinkRef): boolean {
    if (!findNode(content, nodeId)) return false;
    const clean: LinkRef = {
      type: link.type,
      target: String(link.target || '').trim(),
      label: String(link.label || ''),
    };
    if (!linkIsValid(content, clean, nodeId)) return false;
    return commit('添加链接', (draft) => {
      draft.nodes[nodeId]?.links.push(clean);
    });
  }

  function setLink(
    nodeId: string,
    index: number,
    link: LinkRef,
    origin: StoreChangeInfo['origin'] = 'panel'
  ): boolean {
    const node = findNode(content, nodeId);
    const existing = node?.links[index];
    if (!node || !existing) return false;
    const clean: LinkRef = {
      type: link.type,
      target: String(link.target || '').trim(),
      label: String(link.label || ''),
    };
    if (!linkIsValid(content, clean, nodeId)) return false;
    if (
      existing.type === clean.type &&
      existing.target === clean.target &&
      existing.label === clean.label
    ) {
      return false;
    }
    return commit(
      '修改链接',
      (draft) => {
        const targetNode = draft.nodes[nodeId];
        if (targetNode && targetNode.links[index]) {
          targetNode.links[index] = clean;
        }
      },
      {
        coalesce: `link:${nodeId}:${index}`,
        origin,
        nodeId,
      }
    );
  }

  function removeLink(nodeId: string, index: number): boolean {
    const node = findNode(content, nodeId);
    if (!node || index < 0 || index >= node.links.length) return false;
    return commit('移除链接', (draft) => {
      draft.nodes[nodeId]?.links.splice(index, 1);
    });
  }

  /* ---------------- 页面、时间轴与项目元数据 ---------------- */

  function activePage(): Page {
    return findPage(content, viewState.activePage) ?? content.pages[0]!;
  }

  function addPage(title?: string): string {
    const newPage = createPageRecord(content, title);
    commit('新增页面', (draft) => {
      draft.pages.push(newPage);
      viewState.activePage = newPage.id;
      selection = { nodeId: null, nodeIds: [], axisId: null };
    });
    return newPage.id;
  }

  function deletePage(pageId: string): boolean {
    const plan = computeDeletePagePlan(content, pageId);
    if (!plan) return false;
    const wasActive = viewState.activePage === pageId;
    commit('删除页面', (draft) => {
      applyDeletePageDraft(draft, plan.index, plan.removedNodes, plan.removedAxes);
      if (wasActive) {
        const nextIdx = Math.min(plan.index, draft.pages.length - 1);
        viewState.activePage = draft.pages[nextIdx]?.id ?? '';
      }
      selection = { nodeId: null, nodeIds: [], axisId: null };
    });
    return true;
  }

  function setPageTitle(
    pageId: string,
    title: string,
    origin: StoreChangeInfo['origin'] = 'panel'
  ): boolean {
    const page = findPage(content, pageId);
    if (!page || page.title === title) return false;
    return commit(
      '修改页面名称',
      (draft) => {
        const p = findPage(draft, pageId);
        if (p) p.title = title;
      },
      { coalesce: `pagetitle:${pageId}`, origin }
    );
  }

  function addAxis(pageId?: string, title?: string): string | null {
    const targetPage = findPage(content, pageId || activePage().id);
    if (!targetPage) return null;
    const axisId = uid('ax');
    const axisTitle = title && title.trim() ? title : `时间轴 ${targetPage.axes.length + 1}`;
    commit('新增时间轴', (draft) => {
      const p = findPage(draft, targetPage.id);
      p?.axes.push({ id: axisId, title: axisTitle, nodes: [] });
    });
    return axisId;
  }

  function deleteAxis(axisId: string): boolean {
    const plan = computeDeleteAxisPlan(content, axisId);
    if (!plan) return false;
    commit('删除时间轴', (draft) => {
      applyDeleteAxisDraft(draft, plan.pageId, plan.axisIndex, axisId, plan.removedNodes);
      if (selection.axisId === axisId) {
        selection.axisId = null;
      }
    });
    return true;
  }

  function setAxisTitle(
    axisId: string,
    title: string,
    origin: StoreChangeInfo['origin'] = 'panel'
  ): boolean {
    const found = findAxis(content, axisId);
    if (!found || found.axis.title === title) return false;
    return commit(
      '修改时间轴名称',
      (draft) => {
        const f = findAxis(draft, axisId);
        if (f) f.axis.title = title;
      },
      { coalesce: `axistitle:${axisId}`, origin }
    );
  }

  function moveAxis(axisId: string, index: number): boolean {
    const found = findAxis(content, axisId);
    if (!found) return false;
    const to = Math.max(0, Math.min(index, found.page.axes.length - 1));
    if (to === found.index) return false;
    return commit('调整时间轴顺序', (draft) => {
      const p = findPage(draft, found.page.id);
      if (!p) return;
      const [moved] = p.axes.splice(found.index, 1);
      if (moved) p.axes.splice(to, 0, moved);
    });
  }

  function setProjectTitle(
    title: string,
    origin: StoreChangeInfo['origin'] = 'panel'
  ): boolean {
    if (content.meta.title === title) return false;
    return commit(
      '修改项目名',
      (draft) => {
        draft.meta.title = title;
      },
      { coalesce: 'projecttitle', origin }
    );
  }

  /* ---------------- 瞬态浏览状态（不进撤销栈、不清重做栈、不标脏） ---------------- */

  function isCollapsed(nodeId: string): boolean {
    return Boolean(hasOwn(viewState.collapsed, nodeId) && viewState.collapsed[nodeId]);
  }

  function toggleCollapse(nodeId: string): boolean {
    const node = findNode(content, nodeId);
    if (!node || node.children.length === 0) return false;
    const nextCollapsed = !isCollapsed(nodeId);
    if (nextCollapsed) {
      setOwn(viewState.collapsed, nodeId, true);
    } else {
      delete viewState.collapsed[nodeId];
    }
    emit({
      label: nextCollapsed ? '折叠节点' : '展开节点',
      origin: 'view',
      nodeId,
      transient: true,
    });
    return true;
  }

  function setActivePage(pageId: string): boolean {
    if (!findPage(content, pageId) || viewState.activePage === pageId) return false;
    viewState.activePage = pageId;
    selection = { nodeId: null, nodeIds: [], axisId: null };
    emit({ label: '切换页面', origin: 'view', transient: true });
    return true;
  }

  function setView(view: ViewOrientation): boolean {
    if ((view !== 'vertical' && view !== 'horizontal') || viewState.view === view) return false;
    viewState.view = view;
    emit({
      label: view === 'horizontal' ? '切换为横向' : '切换为纵向',
      origin: 'view',
      transient: true,
    });
    return true;
  }

  function setConnector(style: ConnectorStyleId | string): boolean {
    const normalized = connectorStyle(style);
    if (viewState.connector === normalized) return false;
    viewState.connector = normalized;
    emit({ label: '修改连接线样式', origin: 'view', transient: true });
    return true;
  }

  /* ---------------- 选择 ---------------- */

  function select(
    nodeId: string | null,
    axisId?: string | null,
    opts?: { additive?: boolean; range?: boolean }
  ): void {
    if (nodeId && hasOwn(content.nodes, nodeId)) {
      selection.axisId = null;
      if (opts?.additive) {
        const idx = selection.nodeIds.indexOf(nodeId);
        if (idx >= 0) {
          selection.nodeIds.splice(idx, 1);
          selection.nodeId = selection.nodeIds[selection.nodeIds.length - 1] ?? null;
        } else {
          selection.nodeIds.push(nodeId);
          selection.nodeId = nodeId;
        }
      } else if (opts?.range && selection.nodeId && hasOwn(content.nodes, selection.nodeId)) {
        const order = pageOrder(content, activePage().id);
        const a = order.indexOf(selection.nodeId);
        const b = order.indexOf(nodeId);
        if (a >= 0 && b >= 0) {
          const min = Math.min(a, b);
          const max = Math.max(a, b);
          selection.nodeIds = order.slice(min, max + 1);
          selection.nodeId = nodeId;
        } else {
          selectSingleNodeInternal(nodeId);
        }
      } else {
        selectSingleNodeInternal(nodeId);
      }
    } else {
      selection = {
        nodeId: null,
        nodeIds: [],
        axisId: axisId && findAxis(content, axisId) ? axisId : null,
      };
    }
    emit({ label: '', origin: 'select', transient: true });
  }

  function selectAll(): string[] {
    const all = pageOrder(content, activePage().id);
    selection = {
      nodeId: all[0] ?? null,
      nodeIds: all,
      axisId: null,
    };
    emit({ label: '', origin: 'select', transient: true });
    return [...all];
  }

  /* ---------------- 剪贴板 ---------------- */

  function copyNodes(ids?: readonly string[]): string[] {
    const targets = ids ?? selection.nodeIds;
    const extracted = extractClipboardData(content, targets);
    if (!extracted) return [];
    clipboard = extracted;
    return [...extracted.roots];
  }

  function cutNodes(ids?: readonly string[]): string[] {
    const targets = ids ?? selection.nodeIds;
    const extracted = extractClipboardData(content, targets);
    if (!extracted) return [];
    clipboard = extracted;
    deleteNodes(extracted.roots);
    return [...extracted.roots];
  }

  function paste(target?: PasteTarget): PasteResult | null {
    if (!clipboard || clipboard.roots.length === 0) return null;
    const clip = clipboard;
    let outcome: PasteResult | null = null;
    commit('粘贴节点', (draft) => {
      outcome = applyPasteToDraft(draft, activePage().id, clip, target ?? {});
      if (outcome && outcome.roots.length > 0) {
        expandNodeInView(outcome.targetParentNodeId);
        selection = {
          nodeId: outcome.roots[0] ?? null,
          nodeIds: [...outcome.roots],
          axisId: null,
        };
      }
    });
    if (outcome && (outcome as PasteResult).roots[0]) {
      emitFocusNodeAsync((outcome as PasteResult).roots[0]!);
    }
    return outcome;
  }

  function duplicateNodes(ids?: readonly string[]): string[] {
    const targets = ids ?? selection.nodeIds;
    const tops = topmost(content, targets);
    if (tops.length === 0) return [];
    let created: string[] = [];
    commit(`原地复制 ${tops.length} 个节点`, (draft) => {
      created = applyDuplicateDraft(draft, tops);
      if (created.length > 0) {
        selection = {
          nodeId: created[0] ?? null,
          nodeIds: [...created],
          axisId: null,
        };
      }
    });
    return created;
  }

  /* ---------------- 撤销 / 重做（仅回放内容补丁，保留浏览状态） ---------------- */

  function undo(): string | null {
    const entry = undoStack.pop();
    if (!entry) return null;

    content = applyPatches(content, entry.inversePatches);
    currentRev = entry.beforeRev;
    selection = cloneSelection(entry.beforeSelection);
    sanitizeViewAndSelection();

    redoStack.push(entry);
    lastCoalesceKey = null;
    emit({ label: `撤销：${entry.label}`, origin: 'undo' });
    return entry.label;
  }

  function redo(): string | null {
    const entry = redoStack.pop();
    if (!entry) return null;

    content = applyPatches(content, entry.patches);
    currentRev = entry.afterRev;
    selection = cloneSelection(entry.afterSelection);
    sanitizeViewAndSelection();

    pushUndoEntry(entry);
    lastCoalesceKey = null;
    emit({ label: `重做：${entry.label}`, origin: 'redo' });
    return entry.label;
  }

  /* ---------------- 序列化 / 载入 / 重置 / 保存标记 ---------------- */

  function serialize(options?: SerializeOptions): string {
    const prune = options?.prune !== false;
    let exportAssets = content.assets;
    if (prune) {
      exportAssets = {};
      for (const id of Object.keys(content.assets)) {
        if (assetUsage(content, id) > 0) {
          setOwn(exportAssets, id, content.assets[id]!);
        }
      }
    }
    const snapshot: Project = {
      format: FORMAT,
      version: VERSION,
      meta: content.meta,
      viewState,
      assets: exportAssets,
      pages: content.pages,
      nodes: content.nodes,
    };
    return JSON.stringify(snapshot, null, 2);
  }

  function load(rawInput: unknown, opts?: LoadOptions): string[] {
    const parsed = typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput;
    const { project, warnings } = normalizeProject(parsed);

    content = extractContent(project);
    viewState = cloneViewState(project.viewState);
    selection = { nodeId: null, nodeIds: [], axisId: null };
    undoStack.length = 0;
    redoStack.length = 0;
    lastCoalesceKey = null;

    currentRev = nextRev++;
    savedRev = opts?.unsaved ? -1 : currentRev;
    lastSavedAt = opts?.savedAt ?? '';
    lastSavedKind =
      opts?.savedKind === 'draft' ? 'draft' : opts?.unsaved ? '' : 'file';

    sanitizeViewAndSelection();
    emit({ label: '已载入项目', origin: 'io' });
    return warnings;
  }

  function reset(): void {
    const fresh = emptyProject();
    content = extractContent(fresh);
    viewState = cloneViewState(fresh.viewState);
    selection = { nodeId: null, nodeIds: [], axisId: null };
    undoStack.length = 0;
    redoStack.length = 0;
    lastCoalesceKey = null;

    currentRev = nextRev++;
    savedRev = currentRev;
    lastSavedAt = '';
    lastSavedKind = '';

    // 注意：保留 clipboard，以支持跨项目复制粘贴
    emit({ label: '新建项目', origin: 'io' });
  }

  function markSaved(kind: 'file' | 'draft' = 'file', whenIso?: string): void {
    savedRev = currentRev;
    lastSavedAt = whenIso || new Date().toISOString();
    lastSavedKind = kind;
    lastCoalesceKey = null;
    emit({ label: '已保存', origin: 'io' });
  }

  function markUnsaved(): void {
    savedRev = -1;
    lastSavedAt = '';
    lastSavedKind = '';
    lastCoalesceKey = null;
    emit({ label: '', origin: 'io' });
  }

  function subscribe(fn: (info: StoreChangeInfo) => void): () => void {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }

  return {
    get project(): Project {
      return getProject();
    },
    get content(): ProjectContent {
      return content;
    },
    get viewState(): ViewState {
      return viewState;
    },
    get selection(): SelectionState {
      return selection;
    },
    get clipboard(): ClipboardData | null {
      return clipboard;
    },
    get lastSavedAt(): string {
      return lastSavedAt;
    },
    get lastSavedKind(): '' | 'file' | 'draft' {
      return lastSavedKind;
    },

    // 查询
    findPage: (id: string | null | undefined): Page | null => findPage(content, id),
    findAxis: (id: string | null | undefined): FoundAxis | null => findAxis(content, id),
    findNode: (id: string | null | undefined): TimelineNode | null => findNode(content, id),
    locate: (id: string | null | undefined): NodeLocation | null => locateNode(content, id),
    containerList: (cid: string | null | undefined): string[] | null => containerList(content, cid),
    unfiledId: unfiledContainerId,
    isInside: (nodeId: string, ancestorId: string): boolean => isInside(content, nodeId, ancestorId),
    subtreeIds: (nodeId: string): string[] => subtreeIds(content, nodeId),
    docOrder: (nodeId: string): number => docOrder(content, nodeId),
    pageOrder: (pageId?: string): string[] => pageOrder(content, pageId || activePage().id),
    topmost: (ids: readonly string[]): string[] => topmost(content, ids),
    canContain: (containerId: string, ids: readonly string[]): boolean =>
      canContain(content, containerId, ids),
    activePage,
    nodeCount: (): number => Object.keys(content.nodes).length,
    assetUsage: (assetId: string): number => assetUsage(content, assetId),
    nextPageTitle: (): string => nextPageTitle(content),
    isInitialBlank: (): boolean => isInitialBlankProject(content),
    isCollapsed,
    isDirty,
    selectedIds: (): string[] => [...selection.nodeIds],
    linkIsValid: (link: Partial<LinkRef> | null | undefined, ownerId?: string): boolean =>
      linkIsValid(content, link, ownerId),

    // 修改
    commit,
    batch,
    addNodeToAxis,
    addChild,
    addSibling,
    addSiblingBefore,
    addUnfiled,
    deleteNodes,
    deleteNode,
    moveNodes,
    moveNode,
    setField,
    setColorForNodes,
    addAsset,
    removeMedia,
    setMediaCaption,
    embedPathAssets,
    addLink,
    setLink,
    removeLink,
    pruneLinks: (deadNodes?: readonly string[], deadAxes?: readonly string[]) =>
      commit('清理失效链接', (draft) => {
        pruneLinksInDraft(draft, deadNodes, deadAxes);
      }),
    addPage,
    deletePage,
    setPageTitle,
    addAxis,
    deleteAxis,
    setAxisTitle,
    moveAxis,
    setProjectTitle,

    // 浏览状态与选择
    toggleCollapse,
    setActivePage,
    setView,
    setConnector,
    select,
    selectAll,

    // 剪贴板
    copyNodes,
    cutNodes,
    paste,
    duplicateNodes,

    // 历史与存取
    undo,
    redo,
    canUndo: (): boolean => undoStack.length > 0,
    canRedo: (): boolean => redoStack.length > 0,
    serialize,
    load,
    reset,
    markSaved,
    markUnsaved,
    subscribe,
  };
}

export type TimelineStore = ReturnType<typeof createStore>;
