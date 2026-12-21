import type { TimelineStore } from '../../core/index.ts';
import { h } from '../dom.ts';

export interface InlineRenameApi {
  startNodeRename(nodeId: string): void;
  startAxisRename(axisId: string): void;
  commitActive(): boolean;
  cancelActive(): void;
  readonly isRenaming: boolean;
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

/**
 * 画布内就地改名（节点标题 / 时间轴标题）。
 * 同一时间只允许一个活动改名框；外部重绘前可调用 commitActive() 先提交输入。
 */
export function createInlineRename(
  canvasEl: HTMLElement,
  store: TimelineStore
): InlineRenameApi {
  let activeFinish: ((save: boolean) => boolean) | null = null;

  function findNodeTitleEl(nodeId: string): HTMLElement | null {
    return canvasEl.querySelector<HTMLElement>(
      `li.node[data-node-id="${escapeAttrValue(nodeId)}"] > .node-card > .node-title`
    );
  }

  function findAxisTitleEl(axisId: string): HTMLElement | null {
    return canvasEl.querySelector<HTMLElement>(
      `.axis[data-axis-id="${escapeAttrValue(axisId)}"] > .axis-head > .axis-title`
    );
  }

  function commitActive(): boolean {
    return activeFinish ? activeFinish(true) : false;
  }

  function cancelActive(): void {
    activeFinish?.(false);
  }

  function mountInput(
    labelEl: HTMLElement,
    initialValue: string,
    placeholder: string,
    extraStyle: Record<string, string | undefined> | null,
    onCommit: (trimmed: string) => boolean,
    onRestore: () => void
  ): void {
    const parent = labelEl.parentNode;
    if (!parent) return;

    const input = h('input', {
      class: 'rename-input',
      type: 'text',
      value: initialValue,
      placeholder,
      style: extraStyle,
    });

    let done = false;

    function finish(save: boolean): boolean {
      if (done) return false;
      done = true;
      if (activeFinish === finish) activeFinish = null;
      const trimmed = input.value.trim();
      const changed = save ? onCommit(trimmed) : false;
      if (input.parentNode) {
        onRestore();
        input.parentNode.replaceChild(labelEl, input);
      }
      return changed;
    }

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        finish(true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        finish(false);
      }
      event.stopPropagation();
    });
    input.addEventListener('mousedown', (event) => {
      event.stopPropagation();
    });
    input.addEventListener('click', (event) => {
      event.stopPropagation();
    });
    input.addEventListener('blur', () => {
      finish(true);
    });

    activeFinish = finish;
    parent.replaceChild(input, labelEl);
    input.focus();
    input.select();
  }

  function startNodeRename(nodeId: string): void {
    if (activeFinish) activeFinish(true);
    const node = store.findNode(nodeId);
    const labelEl = findNodeTitleEl(nodeId);
    if (!node || !labelEl || !labelEl.parentNode) return;

    const originalTitle = node.title;
    mountInput(
      labelEl,
      originalTitle,
      '节点标题',
      null,
      (trimmed) => {
        if (trimmed !== originalTitle && store.findNode(nodeId)) {
          return store.setField(nodeId, 'title', trimmed, 'action');
        }
        return false;
      },
      () => {
        const fresh = store.findNode(nodeId);
        const text = fresh?.title || '未命名节点';
        labelEl.textContent = text;
        labelEl.classList.toggle('is-empty', !fresh?.title);
      }
    );
  }

  function startAxisRename(axisId: string): void {
    if (activeFinish) activeFinish(true);
    const found = store.findAxis(axisId);
    const labelEl = findAxisTitleEl(axisId);
    if (!found || !labelEl || !labelEl.parentNode) return;

    const originalTitle = found.axis.title;
    const widthPx = Math.max(120, Math.ceil(labelEl.offsetWidth + 24));
    mountInput(
      labelEl,
      originalTitle,
      '时间轴名称',
      { width: `${widthPx}px` },
      (trimmed) => {
        if (trimmed !== originalTitle && store.findAxis(axisId)) {
          return store.setAxisTitle(axisId, trimmed);
        }
        return false;
      },
      () => {
        const fresh = store.findAxis(axisId);
        labelEl.textContent = fresh?.axis.title || '未命名时间轴';
      }
    );
  }

  return {
    startNodeRename,
    startAxisRename,
    commitActive,
    cancelActive,
    get isRenaming(): boolean {
      return activeFinish !== null;
    },
  };
}
