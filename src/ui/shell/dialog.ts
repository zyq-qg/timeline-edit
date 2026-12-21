import { h } from '../dom.ts';
import type {
  AlertOptions,
  ConfirmOptions,
  DialogApi,
  DialogOptions,
} from '../types.ts';

interface StackEntry {
  dismiss: () => void;
}

/**
 * 通用弹窗管理器：支持嵌套栈、仅最顶层响应 Escape、遮罩点击关闭、
 * 异步/同步 onAction 拦截关闭、关闭后恢复打开前焦点。
 */
export function createDialog(): DialogApi {
  const stack: StackEntry[] = [];

  function onDocumentKeyDown(ev: KeyboardEvent): void {
    if (ev.key !== 'Escape') return;
    const top = stack[stack.length - 1];
    if (!top) return;
    ev.preventDefault();
    ev.stopPropagation();
    top.dismiss();
  }

  function pushEntry(entry: StackEntry): void {
    if (stack.length === 0) {
      document.addEventListener('keydown', onDocumentKeyDown, true);
    }
    stack.push(entry);
  }

  function removeEntry(entry: StackEntry): void {
    const idx = stack.indexOf(entry);
    if (idx >= 0) {
      stack.splice(idx, 1);
    }
    if (stack.length === 0) {
      document.removeEventListener('keydown', onDocumentKeyDown, true);
    }
  }

  function open<T = string | boolean | null>(opts: DialogOptions<T>): Promise<T> {
    return new Promise<T>((resolve) => {
      const dismissValue = (
        opts.dismissValue === undefined ? null : opts.dismissValue
      ) as T;
      const previousFocus =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;

      let closed = false;
      let pendingAction = false;

      const entry: StackEntry = {
        dismiss: () => close(dismissValue),
      };

      const buttons = opts.actions.map((action) => {
        const cls = [
          'btn',
          action.primary ? 'btn-primary' : '',
          action.danger ? 'btn-danger' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return h(
          'button',
          {
            class: cls,
            type: 'button',
            disabled: Boolean(action.disabled),
            onclick: () => {
              if (closed || pendingAction || action.disabled) return;
              if (opts.onAction) {
                const outcome = opts.onAction(action.value);
                if (outcome === false) return;
                if (outcome instanceof Promise) {
                  pendingAction = true;
                  outcome
                    .then((res) => {
                      pendingAction = false;
                      if (res !== false && !closed) {
                        close(action.value);
                      }
                    })
                    .catch((err) => {
                      pendingAction = false;
                      console.error(err);
                    });
                  return;
                }
              }
              close(action.value);
            },
          },
          action.label
        );
      });

      const boxClasses = ['dialog'];
      if (opts.wide) boxClasses.push('dialog-wide');
      if (opts.className) boxClasses.push(opts.className);

      const box = h(
        'div',
        {
          class: boxClasses.join(' '),
          role: 'dialog',
          'aria-modal': 'true',
        },
        [
          h('h2', { class: 'dialog-title' }, opts.title || ''),
          h('div', { class: 'dialog-body' }, opts.content ?? null),
          h('div', { class: 'dialog-actions' }, buttons),
        ]
      );

      const overlay = h(
        'div',
        {
          class: 'overlay',
          onmousedown: (ev: MouseEvent) => {
            if (ev.target === overlay) {
              close(dismissValue);
            }
          },
        },
        box
      );

      function close(value: T): void {
        if (closed) return;
        closed = true;
        removeEntry(entry);
        if (overlay.parentNode) {
          overlay.parentNode.removeChild(overlay);
        }
        if (previousFocus && typeof previousFocus.focus === 'function') {
          try {
            previousFocus.focus();
          } catch {
            // 之前的焦点元素可能已被重绘移除
          }
        }
        resolve(value);
      }

      pushEntry(entry);
      document.body.appendChild(overlay);

      if (opts.onOpen) {
        opts.onOpen(box, close);
      }

      const focusTarget =
        box.querySelector<HTMLElement>('[data-autofocus]') ??
        box.querySelector<HTMLElement>('.btn-primary:not(:disabled)') ??
        buttons.find((btn) => !btn.disabled) ??
        null;
      focusTarget?.focus();
    });
  }

  function confirm(opts: ConfirmOptions): Promise<boolean> {
    return open<boolean>({
      title: opts.title ?? '请确认',
      content: h('p', { class: 'dialog-text' }, opts.message),
      actions: [
        { label: opts.cancelLabel ?? '取消', value: false },
        {
          label: opts.okLabel ?? '确定',
          value: true,
          primary: !opts.danger,
          danger: Boolean(opts.danger),
        },
      ],
      dismissValue: false,
    });
  }

  async function alert(opts: AlertOptions): Promise<void> {
    await open<boolean>({
      title: opts.title ?? '提示',
      content: h('p', { class: 'dialog-text' }, opts.message),
      actions: [{ label: opts.okLabel ?? '知道了', value: true, primary: true }],
      dismissValue: true,
    });
  }

  function closeAll(): void {
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (!top) break;
      top.dismiss();
    }
  }

  return {
    open,
    confirm,
    alert,
    get openCount(): number {
      return stack.length;
    },
    closeAll,
  };
}
