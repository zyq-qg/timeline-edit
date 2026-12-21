import { h } from '../dom.ts';
import type { TimelineStore } from '../../core/index.ts';

export interface FocusSnapshot {
  field: string;
  start: number | null;
  end: number | null;
  scrollTop: number | null;
}

export interface FocusKeeper {
  capture(): FocusSnapshot | null;
  restore(snapshot: FocusSnapshot | null): void;
  syncTypingHint(): void;
  clearTypingHint(): void;
  destroy(): void;
}

const FIELD_LABELS: Readonly<Record<string, string>> = {
  title: '标题',
  time: '时刻',
  body: '正文',
  'axis-title': '时间轴名称',
  'project-title': '项目名',
  'page-title': '页面名称',
};

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function fieldLabelOf(field: string): string {
  const known = FIELD_LABELS[field];
  if (known) return known;
  if (/^media:(\d+)$/.test(field)) return '媒体说明';
  const linkMatch = /^link:(\d+):(.+)$/.exec(field);
  if (linkMatch) {
    return linkMatch[2] === 'label' ? '链接文字' : '链接目标';
  }
  return '内容';
}

/**
 * 面板输入焦点保持与折叠祖先「正在输入」浮标控制器。
 *
 * 面板整块重建前调用 capture() 记录当前带 data-field 的控件与光标/滚动位置，
 * 重建后调用 restore() 找回焦点。当焦点位于面板输入框、且主选中节点被某个祖先
 * 折叠隐藏而不在画布中时，沿父链向上找到第一个可见祖先，在其折叠按钮旁挂载浮标。
 */
export function createFocusKeeper(
  panelEl: HTMLElement,
  canvasEl: HTMLElement,
  store: TimelineStore
): FocusKeeper {
  let typingHint: HTMLSpanElement | null = null;
  let focusOutTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;

  function cancelPendingFocusOut(): void {
    if (focusOutTimer !== null) {
      clearTimeout(focusOutTimer);
      focusOutTimer = null;
    }
  }

  function clearTypingHint(): void {
    if (typingHint && typingHint.parentNode) {
      typingHint.parentNode.removeChild(typingHint);
    }
    typingHint = null;
    const marked = canvasEl.querySelectorAll('.is-typing');
    for (const el of marked) {
      el.classList.remove('is-typing');
    }
  }

  function capture(): FocusSnapshot | null {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !panelEl.contains(active)) {
      return null;
    }
    const field = active.dataset.field;
    if (!field) return null;

    const snapshot: FocusSnapshot = {
      field,
      start: null,
      end: null,
      scrollTop: null,
    };

    try {
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
        if (typeof active.selectionStart === 'number') {
          snapshot.start = active.selectionStart;
          snapshot.end = active.selectionEnd;
        }
      }
      // 保留长正文文本域自身的滚动位置，避免重建后跳回顶部
      if (active instanceof HTMLTextAreaElement) {
        snapshot.scrollTop = active.scrollTop;
      }
    } catch {
      // 某些 input 类型不支持 selectionStart / selectionEnd，忽略即可
    }

    return snapshot;
  }

  function restore(snapshot: FocusSnapshot | null): void {
    if (!snapshot) return;
    const selector = `[data-field="${escapeAttrValue(snapshot.field)}"]`;
    const target = panelEl.querySelector(selector);
    if (!(target instanceof HTMLElement)) return;

    target.focus({ preventScroll: true });
    try {
      if (
        snapshot.start !== null &&
        (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
        typeof target.setSelectionRange === 'function'
      ) {
        target.setSelectionRange(snapshot.start, snapshot.end ?? snapshot.start);
      }
      if (snapshot.scrollTop !== null && target instanceof HTMLTextAreaElement) {
        target.scrollTop = snapshot.scrollTop;
      }
    } catch {
      // 某些 input 类型不支持 setSelectionRange，忽略即可
    }
  }

  function syncTypingHint(): void {
    clearTypingHint();
    if (destroyed) return;

    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !panelEl.contains(active)) {
      return;
    }
    const field = active.dataset.field;
    if (!field) return;

    const nodeId = store.selection.nodeId;
    if (!nodeId) return;
    const node = store.findNode(nodeId);
    if (!node) return;

    // 节点自身在画布中可见（包括仅折叠了自己的子节点）时不显示浮标
    if (canvasEl.querySelector(`li.node[data-node-id="${escapeAttrValue(nodeId)}"]`)) {
      return;
    }

    // 沿父链向上找到第一个在画布中可见的祖先节点
    let cur: string | null = store.locate(nodeId)?.parentId ?? null;
    let anchor: Element | null = null;
    const visited = new Set<string>();
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      const found = canvasEl.querySelector(`li.node[data-node-id="${escapeAttrValue(cur)}"]`);
      if (found) {
        anchor = found;
        break;
      }
      cur = store.locate(cur)?.parentId ?? null;
    }
    if (!anchor) return;

    const anchorCard =
      anchor.querySelector(':scope > .node-card') ?? anchor.querySelector('.node-card');
    if (!anchorCard) return;

    const toggle =
      anchorCard.querySelector(':scope > .node-edge > .node-toggle') ??
      anchorCard.querySelector('.node-edge > .node-toggle');
    if (!toggle || !toggle.parentNode) return;

    anchorCard.classList.add('is-typing');
    const name = node.title || '未命名节点';
    const label = fieldLabelOf(field);
    const hintText = `正在输入：${name} · ${label}`;
    typingHint = h('span', { class: 'typing-hint', title: hintText }, hintText);
    toggle.parentNode.appendChild(typingHint);
  }

  function onFocusIn(): void {
    cancelPendingFocusOut();
    syncTypingHint();
  }

  function onFocusOut(): void {
    cancelPendingFocusOut();
    // 微延迟核对：避免焦点在面板内两个控件之间切换时闪烁
    focusOutTimer = setTimeout(() => {
      focusOutTimer = null;
      if (!destroyed) syncTypingHint();
    }, 0);
  }

  panelEl.addEventListener('focusin', onFocusIn);
  panelEl.addEventListener('focusout', onFocusOut);

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    cancelPendingFocusOut();
    panelEl.removeEventListener('focusin', onFocusIn);
    panelEl.removeEventListener('focusout', onFocusOut);
    clearTypingHint();
  }

  return {
    capture,
    restore,
    syncTypingHint,
    clearTypingHint,
    destroy,
  };
}
