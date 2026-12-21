import { h } from '../dom.ts';
import type { ContextMenuApi, MenuItem } from '../types.ts';

const VIEWPORT_MARGIN = 8;

/**
 * 右键菜单控制器：自动贴边夹紧（距视口至少 8px）、首项聚焦、
 * ArrowUp/ArrowDown 循环焦点、Enter/Space 激活、Escape/外部点击/失焦/滚轮关闭。
 */
export function createContextMenu(): ContextMenuApi {
  let menuEl: HTMLElement | null = null;

  function enabledButtons(): HTMLButtonElement[] {
    if (!menuEl) return [];
    return Array.from(
      menuEl.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)')
    );
  }

  function close(): void {
    if (!menuEl) return;
    if (menuEl.parentNode) {
      menuEl.parentNode.removeChild(menuEl);
    }
    menuEl = null;
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('mousedown', onOutsideMouseDown, true);
    window.removeEventListener('blur', onWindowBlur);
    document.removeEventListener('wheel', onWheel, true);
  }

  function onKeyDown(ev: KeyboardEvent): void {
    if (!menuEl) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      return;
    }

    const buttons = enabledButtons();
    if (buttons.length === 0) return;

    const active = document.activeElement;
    const at = active instanceof HTMLButtonElement ? buttons.indexOf(active) : -1;

    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      ev.stopPropagation();
      const next = buttons[(at + 1) % buttons.length];
      next?.focus();
      return;
    }
    if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      ev.stopPropagation();
      const next = buttons[(at - 1 + buttons.length) % buttons.length];
      next?.focus();
      return;
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      if (at >= 0) {
        ev.preventDefault();
        ev.stopPropagation();
        buttons[at]?.click();
      }
    }
  }

  function onOutsideMouseDown(ev: MouseEvent): void {
    if (!menuEl) return;
    const target = ev.target;
    if (target instanceof Node && menuEl.contains(target)) return;
    close();
  }

  function onWindowBlur(): void {
    close();
  }

  function onWheel(): void {
    close();
  }

  function open(x: number, y: number, items: readonly MenuItem[]): void {
    close();
    if (items.length === 0) return;

    const el = h(
      'div',
      { class: 'menu', role: 'menu' },
      items.map((item) => {
        if (item.separator) {
          return h('div', { class: 'menu-separator', role: 'separator' });
        }
        return h(
          'button',
          {
            class: `menu-item${item.danger ? ' menu-item-danger' : ''}`,
            type: 'button',
            role: 'menuitem',
            disabled: Boolean(item.disabled),
            onclick: () => {
              close();
              item.onClick();
            },
          },
          [
            h('span', { class: 'menu-label' }, item.label),
            item.hint ? h('span', { class: 'menu-hint' }, item.hint) : null,
          ]
        );
      })
    );

    menuEl = el;
    document.body.appendChild(el);

    // 贴边时向视口内收拢，保证距四周至少 VIEWPORT_MARGIN px
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - rect.width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.height - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(VIEWPORT_MARGIN, x), maxLeft);
    const top = Math.min(Math.max(VIEWPORT_MARGIN, y), maxTop);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('mousedown', onOutsideMouseDown, true);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('wheel', onWheel, true);

    const first = enabledButtons()[0];
    first?.focus();
  }

  return {
    open,
    close,
    get isOpen(): boolean {
      return menuEl !== null;
    },
  };
}
