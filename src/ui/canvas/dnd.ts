import type { TimelineStore } from '../../core/index.ts';

const EDGE_RATIO = 0.25;
/** 指针离画布边缘多近时开始自动滚动（像素） */
const SCROLL_ZONE = 60;
/** 自动滚动的最快速度（像素/帧） */
const SCROLL_MAX = 22;

type DropZone = 'before' | 'after' | 'inside' | 'append';

interface DropMarker {
  el: HTMLElement;
  zone: DropZone;
  containerId: string;
  index: number;
}

function directCardOf(li: HTMLElement): HTMLElement {
  for (let i = 0; i < li.children.length; i++) {
    const child = li.children[i];
    if (child instanceof HTMLElement && child.classList.contains('node-card')) {
      return child;
    }
  }
  return li;
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

/**
 * 节点拖拽排序、跨轴移动、拖成子节点以及边缘线性加速自动滚动。
 * 返回卸载函数用于清理监听与动画帧。
 */
export function attachCanvasDnd(
  canvasEl: HTMLElement,
  store: TimelineStore,
  onScrolled?: () => void
): () => void {
  let draggingId: string | null = null;
  let draggingIds: string[] = [];
  let marker: DropMarker | null = null;
  let scrollFrame = 0;
  let scrollDelta = { x: 0, y: 0 };

  function scroller(): HTMLElement | null {
    let el: HTMLElement | null = canvasEl;
    while (el && el !== document.body) {
      const style = window.getComputedStyle(el);
      const canY = /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight;
      const canX = /(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth;
      if (canY || canX) return el;
      el = el.parentElement;
    }
    return null;
  }

  function edgeDelta(event: DragEvent, host: HTMLElement): { x: number; y: number } {
    const rect = host.getBoundingClientRect();
    const delta = { x: 0, y: 0 };

    function amount(distance: number): number {
      const ratio = 1 - Math.max(0, Math.min(distance, SCROLL_ZONE)) / SCROLL_ZONE;
      return Math.round(ratio * SCROLL_MAX);
    }

    if (event.clientY - rect.top < SCROLL_ZONE) delta.y = -amount(event.clientY - rect.top);
    else if (rect.bottom - event.clientY < SCROLL_ZONE) delta.y = amount(rect.bottom - event.clientY);

    if (event.clientX - rect.left < SCROLL_ZONE) delta.x = -amount(event.clientX - rect.left);
    else if (rect.right - event.clientX < SCROLL_ZONE) delta.x = amount(rect.right - event.clientX);

    // 按住 Alt 时纵向边缘转为横向滚动
    if (event.altKey && delta.y && !delta.x) {
      delta.x = delta.y;
      delta.y = 0;
    }
    return delta;
  }

  function stopAutoScroll(): void {
    if (scrollFrame) {
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
    }
    scrollDelta = { x: 0, y: 0 };
  }

  function tick(): void {
    scrollFrame = 0;
    if (!draggingId) return;
    const host = scroller();
    if (!host || (!scrollDelta.x && !scrollDelta.y)) return;
    host.scrollLeft += scrollDelta.x;
    host.scrollTop += scrollDelta.y;
    onScrolled?.();
    scrollFrame = requestAnimationFrame(tick);
  }

  function startAutoScroll(): void {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(tick);
  }

  function clearMarker(): void {
    if (!marker) return;
    marker.el.classList.remove('drop-before', 'drop-after', 'drop-inside', 'drop-append-target');
    marker = null;
  }

  function isHorizontal(): boolean {
    return canvasEl.dataset.orientation === 'horizontal';
  }

  function zoneOf(event: DragEvent, card: HTMLElement): 'before' | 'after' | 'inside' {
    const rect = card.getBoundingClientRect();
    const ratio = isHorizontal()
      ? (event.clientX - rect.left) / Math.max(rect.width, 1)
      : (event.clientY - rect.top) / Math.max(rect.height, 1);
    if (ratio < EDGE_RATIO) return 'before';
    if (ratio > 1 - EDGE_RATIO) return 'after';
    return 'inside';
  }

  function canDropInto(containerId: string): boolean {
    return store.canContain(containerId, draggingIds);
  }

  function resolve(card: HTMLElement, zone: 'before' | 'after' | 'inside'): DropMarker | null {
    const nodeId = card.dataset.nodeId;
    if (!nodeId) return null;
    const loc = store.locate(nodeId);
    if (!loc) return null;

    if (zone === 'inside') {
      if (draggingIds.includes(nodeId)) return null;
      if (!canDropInto(nodeId)) return null;
      const targetNode = store.findNode(nodeId);
      if (!targetNode) return null;
      return {
        el: card,
        zone,
        containerId: nodeId,
        index: targetNode.children.length,
      };
    }

    const containerId = loc.parentId || loc.axisId;
    if (!containerId || draggingIds.includes(containerId)) return null;
    if (!canDropInto(containerId)) return null;
    return {
      el: card,
      zone,
      containerId,
      index: zone === 'before' ? loc.index : loc.index + 1,
    };
  }

  function closestWithData(target: EventTarget | null, key: 'nodeId' | 'containerId' | 'axisId'): HTMLElement | null {
    let el: Node | null = target instanceof Node ? target : null;
    while (el && el !== canvasEl) {
      if (el instanceof HTMLElement && el.dataset[key]) {
        return el;
      }
      el = el.parentNode;
    }
    return null;
  }

  function candidateAt(event: DragEvent): DropMarker | null {
    const nodeEl = closestWithData(event.target, 'nodeId');
    const targetNodeId = nodeEl?.dataset.nodeId;
    if (nodeEl && targetNodeId) {
      // 悬停在正在拖动的节点自身或其不合法目标（如自身子孙）上时，
      // 绝不穿透回退成外层 .axis-body 的 append（避免误移到轴尾）
      if (draggingIds.includes(targetNodeId)) return null;
      const card = nodeEl.classList.contains('node-card') ? nodeEl : directCardOf(nodeEl);
      const zone = zoneOf(event, card);
      let candidate = resolve(card, zone);
      // 中间区不合法（如目标是自己的子孙）时回退为前后插
      if (!candidate && zone === 'inside') {
        candidate = resolve(card, 'after') || resolve(card, 'before');
      }
      return candidate;
    }

    const containerEl =
      closestWithData(event.target, 'containerId') || closestWithData(event.target, 'axisId');
    if (!containerEl) return null;
    const containerId = containerEl.dataset.containerId || containerEl.dataset.axisId;
    if (!containerId || !canDropInto(containerId)) return null;
    const list = store.containerList(containerId);
    if (!list) return null;
    const bodyEl = containerEl.querySelector<HTMLElement>('.axis-body') || containerEl;
    return {
      el: bodyEl,
      zone: 'append',
      containerId,
      index: list.length,
    };
  }

  function showMarker(candidate: DropMarker): void {
    if (candidate.zone === 'append') {
      clearMarker();
      candidate.el.classList.add('drop-append-target');
    } else {
      if (marker && marker.el === candidate.el && marker.zone === candidate.zone) return;
      clearMarker();
      candidate.el.classList.add(`drop-${candidate.zone}`);
    }
    marker = candidate;
  }

  function clearDragging(): void {
    for (const id of draggingIds) {
      const li = canvasEl.querySelector<HTMLElement>(
        `li.node[data-node-id="${escapeAttrValue(id)}"]`
      );
      if (li) directCardOf(li).classList.remove('dragging');
    }
    draggingId = null;
    draggingIds = [];
    canvasEl.classList.remove('drag-active');
    stopAutoScroll();
    clearMarker();
  }

  function onDragStart(event: DragEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('.node-toggle, .thumb, .chip, .rename-input')) {
      event.preventDefault();
      return;
    }
    const li = closestWithData(event.target, 'nodeId');
    const nodeId = li?.dataset.nodeId;
    if (!li || !nodeId) return;

    draggingId = nodeId;
    const selected = store.selectedIds();
    draggingIds = selected.includes(nodeId) ? selected : [nodeId];
    for (const id of draggingIds) {
      const item = canvasEl.querySelector<HTMLElement>(
        `li.node[data-node-id="${escapeAttrValue(id)}"]`
      );
      if (item) directCardOf(item).classList.add('dragging');
    }
    canvasEl.classList.add('drag-active');
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', nodeId);
    }
  }

  function onDragEnd(): void {
    clearDragging();
  }

  function onDragOver(event: DragEvent): void {
    if (!draggingId) return;
    const candidate = candidateAt(event);
    if (!candidate) {
      clearMarker();
    } else {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      showMarker(candidate);
    }

    const host = scroller();
    if (host) {
      scrollDelta = edgeDelta(event, host);
      if (scrollDelta.x || scrollDelta.y) startAutoScroll();
      else stopAutoScroll();
    }
  }

  function onDragLeave(event: DragEvent): void {
    const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (marker && (!related || !marker.el.contains(related))) {
      clearMarker();
    }
    if (!related || !canvasEl.contains(related)) {
      stopAutoScroll();
    }
  }

  function onDrop(event: DragEvent): void {
    if (!draggingId) return;
    event.preventDefault();
    const ids = draggingIds.slice();
    const target = candidateAt(event);
    stopAutoScroll();
    clearDragging();
    if (!target) return;
    store.moveNodes(ids, target.containerId, target.index);
  }

  canvasEl.addEventListener('dragstart', onDragStart);
  canvasEl.addEventListener('dragend', onDragEnd);
  canvasEl.addEventListener('dragover', onDragOver);
  canvasEl.addEventListener('dragleave', onDragLeave);
  canvasEl.addEventListener('drop', onDrop);

  return () => {
    stopAutoScroll();
    clearDragging();
    canvasEl.removeEventListener('dragstart', onDragStart);
    canvasEl.removeEventListener('dragend', onDragEnd);
    canvasEl.removeEventListener('dragover', onDragOver);
    canvasEl.removeEventListener('dragleave', onDragLeave);
    canvasEl.removeEventListener('drop', onDrop);
  };
}
