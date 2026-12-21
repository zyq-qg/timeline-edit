import { TOAST_MS, UNDO_TOAST_MS } from '../../core/index.ts';
import { clear, h } from '../dom.ts';
import type { ToastApi, ToastOptions } from '../types.ts';

/**
 * 轻提示控制器：普通提示默认停留 TOAST_MS（3200ms）且不拦截点击；
 * 带操作按钮时默认停留 UNDO_TOAST_MS（6000ms）并启用 `.toast-has-action`。
 */
export function createToast(toastEl: HTMLElement): ToastApi {
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function hide(): void {
    clearTimer();
    toastEl.className = 'toast';
  }

  function show(msg: string, opts?: ToastOptions): void {
    const kind = opts?.kind && opts.kind !== 'info' ? opts.kind : '';
    const action = opts?.action ?? null;
    const duration = opts?.duration ?? (action ? UNDO_TOAST_MS : TOAST_MS);

    clear(toastEl);
    toastEl.appendChild(h('span', { class: 'toast-text' }, msg));
    if (action) {
      toastEl.appendChild(
        h(
          'button',
          {
            class: 'toast-action',
            type: 'button',
            onclick: () => {
              hide();
              action.onClick();
            },
          },
          action.label || '撤销'
        )
      );
    }

    const classes = ['toast', 'is-visible'];
    if (kind === 'warn') classes.push('toast-warn');
    else if (kind === 'error') classes.push('toast-error');
    if (action) classes.push('toast-has-action');
    toastEl.className = classes.join(' ');

    clearTimer();
    timer = setTimeout(hide, duration);
  }

  return { show, hide };
}
