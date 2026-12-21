import { bus, type LinkRef, type TimelineStore } from '../../core/index.ts';
import { h } from '../dom.ts';
import type { CanvasViewApi } from '../canvas/index.ts';
import type { DialogApi, ToastApi } from '../types.ts';

export interface GotoNodeOptions {
  from?: string | null;
}

function fallbackCopy(text: string, toast: ToastApi): void {
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try {
    document.execCommand('copy');
    toast.show('已复制路径');
  } catch {
    toast.show('复制失败，请手动选中路径', { kind: 'error' });
  }
  document.body.removeChild(area);
}

/** 校正亚像素取整带来的轻微遮挡，给滚动容器上下留 8px 呼吸空间 */
function ensureCardPadding(canvasEl: HTMLElement | null, canvasView: CanvasViewApi, nodeId: string): void {
  if (!canvasEl) return;
  const li = canvasView.getNodeElement(nodeId);
  if (!li) return;
  const card = li.querySelector<HTMLElement>(':scope > .node-card');
  if (!card) return;
  const cr = canvasEl.getBoundingClientRect();
  const rect = card.getBoundingClientRect();
  const pad = 8;
  if (rect.bottom > cr.bottom - pad) {
    canvasEl.scrollTop += Math.ceil(rect.bottom - cr.bottom + pad);
  } else if (rect.top < cr.top + pad) {
    canvasEl.scrollTop -= Math.ceil(cr.top + pad - rect.top);
  }
}

/**
 * 把目标节点带到眼前：切页（含未归类节点） → 展开沿途折叠祖先 → 选中 → 滚进视野。
 * 返回 false 表示节点不存在。
 */
export function gotoNode(
  store: TimelineStore,
  canvasView: CanvasViewApi,
  nodeId: string,
  opts?: GotoNodeOptions
): boolean {
  if (!store.findNode(nodeId)) return false;

  const loc = store.locate(nodeId);
  if (loc && loc.pageId !== store.viewState.activePage) {
    store.setActivePage(loc.pageId);
  }

  // 沿父链向上展开所有折叠祖先（v4 折叠状态在 store.viewState.collapsed）
  let cursor = loc ? loc.parentId : null;
  while (cursor && store.findNode(cursor)) {
    if (store.isCollapsed(cursor)) {
      store.toggleCollapse(cursor);
    }
    const parentLoc = store.locate(cursor);
    cursor = parentLoc ? parentLoc.parentId : null;
  }

  store.select(nodeId);
  canvasView.scrollToNode(nodeId);
  bus.emit('focus-node', { nodeId, from: opts?.from ?? null });
  return true;
}

/** 跳转到指定时间轴：必要时先切页、选中时间轴、滚入视野 */
export function gotoAxis(
  store: TimelineStore,
  canvasView: CanvasViewApi,
  axisId: string
): boolean {
  const found = store.findAxis(axisId);
  if (!found) return false;
  if (found.page.id !== store.viewState.activePage) {
    store.setActivePage(found.page.id);
  }
  store.select(null, axisId);
  canvasView.scrollToAxis(axisId);
  bus.emit('focus-axis', { axisId });
  return true;
}

/** 执行四类链接跳转：web / file / node / axis */
export function followLink(
  store: TimelineStore,
  dialog: DialogApi,
  toast: ToastApi,
  canvasView: CanvasViewApi,
  link: LinkRef,
  fromNodeId?: string
): void {
  if (link.type === 'web') {
    const url = /^https?:\/\//i.test(link.target) ? link.target : `https://${link.target}`;
    window.open(url, '_blank', 'noopener');
    return;
  }

  if (link.type === 'file') {
    void dialog
      .open<'copy' | null>({
        title: '本地路径',
        content: [
          h('p', { class: 'dialog-text' }, link.target),
          h(
            'p',
            { class: 'dialog-hint' },
            '浏览器出于安全考虑，不允许网页直接打开本地文件。' +
              '请复制上面的路径，到资源管理器或对应程序里打开。'
          ),
        ],
        actions: [
          { label: '复制路径', value: 'copy', primary: true },
          { label: '关闭', value: null },
        ],
        dismissValue: null,
      })
      .then((result) => {
        if (result !== 'copy') return;
        const text = link.target;
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard
            .writeText(text)
            .then(() => {
              toast.show('已复制路径');
            })
            .catch(() => {
              fallbackCopy(text, toast);
            });
        } else {
          fallbackCopy(text, toast);
        }
      });
    return;
  }

  if (link.type === 'node') {
    if (!gotoNode(store, canvasView, link.target, { from: fromNodeId ?? null })) {
      toast.show('链接指向的节点已不存在', { kind: 'warn' });
    }
    return;
  }

  if (link.type === 'axis') {
    if (!gotoAxis(store, canvasView, link.target)) {
      toast.show('链接指向的时间轴已不存在', { kind: 'warn' });
    }
  }
}

/** 订阅 bus 的 focus-node / focus-axis 事件，使新建/粘贴/跳转自动滚入视野 */
export function attachNavigationBus(
  canvasEl: HTMLElement | null,
  canvasView: CanvasViewApi
): () => void {
  const offNode = bus.on('focus-node', (payload) => {
    canvasView.scrollToNode(payload.nodeId);
    ensureCardPadding(canvasEl, canvasView, payload.nodeId);
  });
  const offAxis = bus.on('focus-axis', (payload) => {
    canvasView.scrollToAxis(payload.axisId);
  });
  return () => {
    offNode();
    offAxis();
  };
}
