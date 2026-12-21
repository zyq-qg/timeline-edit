import {
  excerpt,
  keywords,
  searchNodes,
  type SearchResult,
  type SearchScope,
  type TimelineStore,
} from '../../core/index.ts';
import { clear, h } from '../dom.ts';

export interface SearchModalApi {
  open(): void;
  close(): void;
  toggle(): void;
  readonly isOpen: boolean;
}

/**
 * 搜索定位弹窗（Ctrl+K）：复用 core/search/search.ts 进行跨字段关键词匹配，
 * 支持「全部页面 / 当前页面」范围切换、方向键循环高亮、回车或点击跳转。
 */
export function createSearchModal(
  store: TimelineStore,
  onGotoNode: (nodeId: string) => void
): SearchModalApi {
  let overlayEl: HTMLElement | null = null;
  let inputEl: HTMLInputElement | null = null;
  let listEl: HTMLUListElement | null = null;
  let scopeEl: HTMLElement | null = null;
  let hintEl: HTMLElement | null = null;
  let previousFocus: HTMLElement | null = null;

  let results: SearchResult[] = [];
  let activeIndex = 0;
  let scope: SearchScope = 'all';

  function close(): void {
    if (!overlayEl) return;
    if (overlayEl.parentNode) {
      overlayEl.parentNode.removeChild(overlayEl);
    }
    overlayEl = null;
    inputEl = null;
    listEl = null;
    scopeEl = null;
    hintEl = null;
    results = [];
    activeIndex = 0;
    document.removeEventListener('keydown', onKeyDown, true);

    if (previousFocus && typeof previousFocus.focus === 'function') {
      try {
        previousFocus.focus();
      } catch {
        // 之前的焦点元素可能已被重绘移除
      }
    }
    previousFocus = null;
  }

  function updateActiveHighlight(): void {
    if (!listEl) return;
    const rows = listEl.querySelectorAll<HTMLElement>('.search-item');
    rows.forEach((row, idx) => {
      const isActive = idx === activeIndex;
      row.classList.toggle('is-active', isActive);
      row.setAttribute('aria-selected', String(isActive));
    });
  }

  function moveActive(delta: number): void {
    if (results.length === 0 || !listEl) return;
    activeIndex = (activeIndex + delta + results.length) % results.length;
    updateActiveHighlight();
    const row = listEl.querySelector<HTMLElement>('.search-item.is-active');
    row?.scrollIntoView?.({ block: 'nearest' });
  }

  function choose(index: number): void {
    const hit = results[index];
    if (!hit) return;
    close();
    onGotoNode(hit.nodeId);
  }

  function onKeyDown(ev: KeyboardEvent): void {
    if (!overlayEl) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      return;
    }
    if (ev.isComposing) return;
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      ev.stopPropagation();
      moveActive(1);
      return;
    }
    if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      ev.stopPropagation();
      moveActive(-1);
      return;
    }
    if (ev.key === 'Enter') {
      ev.preventDefault();
      ev.stopPropagation();
      choose(activeIndex);
    }
  }

  function renderList(): void {
    if (!listEl || !hintEl) return;
    clear(listEl);

    const query = inputEl?.value ?? '';
    if (results.length === 0) {
      listEl.appendChild(
        h(
          'li',
          { class: 'search-empty' },
          query.trim() ? '没有匹配的节点' : '输入关键词开始搜索'
        )
      );
      hintEl.textContent = '';
      return;
    }

    hintEl.textContent = `${results.length} 个结果`;
    const words = keywords(query);

    results.forEach((hit, index) => {
      const { node } = hit;
      const isActive = index === activeIndex;
      const item = h(
        'li',
        {
          class: `search-item${isActive ? ' is-active' : ''}`,
          role: 'option',
          'aria-selected': String(isActive),
          dataset: { index: String(index) },
          onclick: () => {
            choose(index);
          },
          onmousemove: () => {
            if (activeIndex === index) return;
            activeIndex = index;
            updateActiveHighlight();
          },
        },
        [
          h('div', { class: 'search-item-main' }, [
            h('span', { class: 'search-item-title' }, node.title || '未命名节点'),
            hit.fields.length > 0
              ? h('span', { class: 'search-item-fields' }, hit.fields.join(' / '))
              : null,
          ]),
          h('div', { class: 'search-item-where' }, hit.where),
          node.body && hit.fields.includes('正文')
            ? h('div', { class: 'search-item-excerpt' }, excerpt(node.body, words))
            : null,
        ]
      );
      listEl?.appendChild(item);
    });
  }

  function refresh(): void {
    if (!overlayEl || !inputEl) return;
    results = searchNodes(store.content, store.viewState.activePage, inputEl.value, {
      scope,
    });
    activeIndex = 0;
    renderList();
  }

  function createScopeButton(value: SearchScope, label: string): HTMLButtonElement {
    return h(
      'button',
      {
        class: `seg-btn${scope === value ? ' is-active' : ''}`,
        type: 'button',
        'aria-pressed': String(scope === value),
        dataset: { scope: value },
        onclick: () => {
          if (scope === value) return;
          scope = value;
          scopeEl?.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
            const active = btn.dataset.scope === scope;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
          });
          refresh();
          inputEl?.focus();
        },
      },
      label
    );
  }

  function open(): void {
    if (overlayEl) return;
    previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    results = [];
    activeIndex = 0;

    inputEl = h('input', {
      class: 'search-input',
      type: 'text',
      placeholder: '搜索标题、正文、时刻、链接…',
      'aria-label': '搜索节点',
      oninput: () => {
        refresh();
      },
    });

    listEl = h('ul', { class: 'search-list', role: 'listbox' });
    hintEl = h('span', { class: 'search-hint' }, '');
    scopeEl = h('span', { class: 'seg' }, [
      createScopeButton('all', '全部页面'),
      createScopeButton('page', '当前页面'),
    ]);

    const box = h(
      'div',
      {
        class: 'search-box',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '搜索节点',
      },
      [
        h('div', { class: 'search-head' }, [inputEl, scopeEl]),
        listEl,
        h('div', { class: 'search-foot' }, [
          hintEl,
          h('span', { class: 'search-keys' }, '↑↓ 选择 · 回车 跳转 · Esc 关闭'),
        ]),
      ]
    );

    const overlay = h(
      'div',
      {
        class: 'search-overlay',
        onmousedown: (ev: MouseEvent) => {
          if (ev.target === overlay) {
            close();
          }
        },
      },
      box
    );

    overlayEl = overlay;
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKeyDown, true);
    renderList();
    inputEl.focus();
  }

  function toggle(): void {
    if (overlayEl) {
      close();
    } else {
      open();
    }
  }

  return {
    open,
    close,
    toggle,
    get isOpen(): boolean {
      return overlayEl !== null;
    },
  };
}
