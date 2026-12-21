import { branchColor, type Axis, type Page, type TimelineStore } from '../../core/index.ts';
import { h } from '../dom.ts';
import type { AssetRuntimeProvider, UiActionHooks } from '../types.ts';
import { createConnectors, type ConnectorsController } from './connectors.ts';
import { attachCanvasDnd } from './dnd.ts';
import {
  directCardOf,
  patchNodeCard,
  renderNodeItem,
  type NodeCardContext,
} from './node-card.ts';
import { createInlineRename, type InlineRenameApi } from './rename.ts';
import { createZoomController, type ZoomController } from './zoom.ts';

export interface CanvasViewOptions {
  canvasEl: HTMLElement;
  panelEl: HTMLElement | null;
  store: TimelineStore;
  assets: AssetRuntimeProvider;
  hooks: Pick<
    UiActionHooks,
    | 'onFollowLink'
    | 'onOpenMediaPreview'
    | 'onOpenNodeContextMenu'
    | 'onOpenAxisContextMenu'
    | 'onOpenCanvasContextMenu'
  >;
  onZoomChange?: (scale: number) => void;
}

export interface CanvasViewApi {
  renderFull(): void;
  patchNode(nodeId: string): boolean;
  syncSelectionClasses(): void;
  scrollToNode(nodeId: string): void;
  focusSelectedCard(): void;
  scrollToAxis(axisId: string): void;
  getNodeElement(nodeId: string): HTMLLIElement | null;
  readonly zoom: ZoomController;
  readonly connectors: ConnectorsController;
  readonly rename: InlineRenameApi;
  destroy(): void;
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

export function createCanvasView(opts: CanvasViewOptions): CanvasViewApi {
  const { canvasEl, panelEl, store, assets, hooks, onZoomChange } = opts;

  const nodeElMap = new Map<string, HTMLLIElement>();
  const rename = createInlineRename(canvasEl, store);
  const zoom = createZoomController(canvasEl, panelEl, (scale) => {
    onZoomChange?.(scale);
    connectors.schedule();
  });
  const connectors = createConnectors(canvasEl, store, () => zoom.get());

  const cardCtx: NodeCardContext = {
    store,
    assets,
    hooks,
    rename,
    nodeElMap,
    onScheduleConnectors: () => connectors.schedule(),
  };

  const detachDnd = attachCanvasDnd(canvasEl, store, () => connectors.schedule());

  function renderAxis(axis: Axis, orientation: 'vertical' | 'horizontal'): HTMLElement {
    const selected = store.selection.axisId === axis.id;
    const body = h(
      'ol',
      { class: 'axis-body' },
      axis.nodes.map((nid, index) => renderNodeItem(cardCtx, nid, 0, branchColor(index), false))
    );

    if (axis.nodes.length === 0) {
      body.appendChild(h('li', { class: 'axis-empty' }, '还没有节点'));
    }

    const head = h(
      'div',
      {
        class: 'axis-head',
        oncontextmenu: (event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
          store.select(null, axis.id);
          hooks.onOpenAxisContextMenu(event, axis.id);
        },
      },
      [
        h(
          'button',
          {
            class: `axis-title${selected ? ' is-selected' : ''}`,
            type: 'button',
            title: '选中这条时间轴；双击可改名',
            onclick: (event: MouseEvent) => {
              event.stopPropagation();
              store.select(null, axis.id);
            },
            ondblclick: (event: MouseEvent) => {
              event.stopPropagation();
              event.preventDefault();
              rename.startAxisRename(axis.id);
            },
          },
          axis.title || '未命名时间轴'
        ),
        h('span', { class: 'axis-count' }, `${axis.nodes.length} 个顶层节点`),
        h(
          'button',
          {
            class: 'axis-add',
            type: 'button',
            title: '在这条时间轴末尾新增节点',
            onclick: (event: MouseEvent) => {
              event.stopPropagation();
              store.addNodeToAxis(axis.id);
            },
          },
          '＋ 节点'
        ),
      ]
    );

    const hasRootTimes = axis.nodes.some((nid) => Boolean(store.findNode(nid)?.time));

    return h(
      'section',
      {
        class:
          `axis axis-${orientation}` +
          (selected ? ' is-selected' : '') +
          (hasRootTimes ? ' has-root-times' : ''),
        dataset: {
          axisId: axis.id,
          containerId: axis.id,
        },
      },
      [head, body]
    );
  }

  function renderUnfiled(page: Page, orientation: 'vertical' | 'horizontal'): HTMLElement | null {
    const ids = page.unfiled;
    if (!ids || ids.length === 0) return null;

    const unfiledId = store.unfiledId(page.id);
    const body = h(
      'ol',
      { class: 'axis-body unfiled-body' },
      ids.map((nid, index) => renderNodeItem(cardCtx, nid, 0, branchColor(index), true))
    );

    const head = h('div', { class: 'axis-head' }, [
      h('span', { class: 'axis-title unfiled-title' }, '未归类'),
      h('span', { class: 'axis-count' }, `${ids.length} 个节点`),
      h('span', { class: 'unfiled-hint' }, '拖到某条时间轴上，或者右键删除'),
    ]);

    return h(
      'section',
      {
        class: `axis axis-${orientation} axis-unfiled`,
        dataset: {
          axisId: unfiledId,
          containerId: unfiledId,
        },
      },
      [head, body]
    );
  }

  function renderFull(): void {
    // 外部重绘前先提交活动中的改名框输入，防止丢字
    rename.commitActive();

    const page = store.activePage();
    const orientation = store.viewState.view;
    canvasEl.dataset.orientation = orientation;

    nodeElMap.clear();

    const wrap = h('div', {
      class: `axes axes-${orientation}`,
      dataset: { orientation },
    });

    for (const axis of page.axes) {
      wrap.appendChild(renderAxis(axis, orientation));
    }

    const unfiled = renderUnfiled(page, orientation);
    if (unfiled) wrap.appendChild(unfiled);

    wrap.appendChild(
      h(
        'button',
        {
          class: orientation === 'horizontal' ? 'add-axis add-axis-inline' : 'add-axis',
          type: 'button',
          title: '在当前页面增加一条同级时间轴',
          onclick: (event: MouseEvent) => {
            event.stopPropagation();
            store.addAxis(page.id);
          },
        },
        '＋ 时间轴'
      )
    );

    const { stage } = zoom.ensureLayers();
    stage.replaceChildren(wrap);
    zoom.syncSizer();
    connectors.refresh();
  }

  function patchNode(nodeId: string): boolean {
    return patchNodeCard(cardCtx, nodeId);
  }

  function syncSelectionClasses(): void {
    const sel = store.selection;
    const selectedSet = new Set(sel.nodeIds);

    // 清理旧卡片选中态与 roving tabindex
    const oldCards = canvasEl.querySelectorAll<HTMLElement>(
      '.node-card.is-selected, .node-card.is-primary, .node-card[tabindex="0"]'
    );
    for (let i = 0; i < oldCards.length; i++) {
      const card = oldCards[i]!;
      const cid = card.dataset.nodeId;
      if (!cid || !selectedSet.has(cid)) {
        card.classList.remove('is-selected');
        card.setAttribute('aria-selected', 'false');
      }
      if (cid !== sel.nodeId) {
        card.classList.remove('is-primary');
        card.tabIndex = -1;
      }
    }

    // 应用新卡片选中态
    for (const id of sel.nodeIds) {
      const li = nodeElMap.get(id);
      const card = directCardOf(li);
      if (!card) continue;
      card.classList.add('is-selected');
      card.setAttribute('aria-selected', 'true');
      const isPrimary = id === sel.nodeId;
      card.classList.toggle('is-primary', isPrimary);
      card.tabIndex = isPrimary ? 0 : -1;
    }

    // 同步时间轴选中态
    const axes = canvasEl.querySelectorAll<HTMLElement>('.axis');
    for (let i = 0; i < axes.length; i++) {
      const axisEl = axes[i]!;
      const isAxisSelected = Boolean(sel.axisId && axisEl.dataset.axisId === sel.axisId);
      axisEl.classList.toggle('is-selected', isAxisSelected);
      const titleEl = axisEl.querySelector<HTMLElement>(':scope > .axis-head > .axis-title');
      if (titleEl && !titleEl.classList.contains('unfiled-title')) {
        titleEl.classList.toggle('is-selected', isAxisSelected);
      }
    }
  }

  function scrollToNode(nodeId: string): void {
    const li = nodeElMap.get(nodeId);
    const card = directCardOf(li);
    if (!card || !card.isConnected) return;
    card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function focusSelectedCard(): void {
    const primaryId = store.selection.nodeId;
    if (!primaryId) return;
    const li = nodeElMap.get(primaryId);
    const card = directCardOf(li);
    if (!card || !card.isConnected) return;
    card.focus({ preventScroll: true });
  }

  function scrollToAxis(axisId: string): void {
    const axisEl = canvasEl.querySelector<HTMLElement>(
      `.axis[data-axis-id="${escapeAttrValue(axisId)}"]`
    );
    if (!axisEl) return;
    axisEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function getNodeElement(nodeId: string): HTMLLIElement | null {
    const el = nodeElMap.get(nodeId);
    return el && el.isConnected ? el : null;
  }

  function onBlankClick(event: MouseEvent): void {
    if (event.target instanceof Element) {
      if (event.target.closest('.node-card, .axis-head, button, a, input, textarea, select')) {
        return;
      }
    }
    store.select(null);
  }

  function onBlankContextMenu(event: MouseEvent): void {
    if (event.target instanceof Element) {
      if (event.target.closest('.node-card, .axis-head')) {
        return;
      }
    }
    event.preventDefault();
    hooks.onOpenCanvasContextMenu(event);
  }

  canvasEl.addEventListener('click', onBlankClick);
  canvasEl.addEventListener('contextmenu', onBlankContextMenu);

  function destroy(): void {
    rename.cancelActive();
    detachDnd();
    connectors.destroy();
    zoom.destroy();
    canvasEl.removeEventListener('click', onBlankClick);
    canvasEl.removeEventListener('contextmenu', onBlankContextMenu);
    nodeElMap.clear();
  }

  return {
    renderFull,
    patchNode,
    syncSelectionClasses,
    scrollToNode,
    focusSelectedCard,
    scrollToAxis,
    getNodeElement,
    zoom,
    connectors,
    rename,
    destroy,
  };
}
