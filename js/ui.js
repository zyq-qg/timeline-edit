/* 弹窗、确认框与轻提示。 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var openCount = 0;

  /**
   * 通用弹窗。opts = {title, content, actions:[{label, value, primary, danger}],
   *                 dismissValue, wide, className, onOpen(box, close)}
   * 返回 Promise，点按钮时得到对应 value，按 Esc 或点遮罩得到 dismissValue。
   * onOpen 的第二个参数 close(value) 让内容区里的按钮也能直接关闭并带回结果。
   */
  function dialog(opts) {
    return new Promise(function (resolve) {
      var dismiss = opts.dismissValue === undefined ? null : opts.dismissValue;
      var previousFocus = document.activeElement;

      var buttons = (opts.actions || []).map(function (action) {
        return TL.h('button', {
          class: 'btn' + (action.primary ? ' btn-primary' : '') + (action.danger ? ' btn-danger' : ''),
          type: 'button',
          onclick: function () { close(action.value); }
        }, action.label);
      });

      var box = TL.h('div', {
        class: 'dialog' + (opts.wide ? ' dialog-wide' : '') +
          (opts.className ? ' ' + opts.className : ''),
        role: 'dialog',
        'aria-modal': 'true'
      }, [
        TL.h('h2', { class: 'dialog-title' }, opts.title || ''),
        TL.h('div', { class: 'dialog-body' }, opts.content || null),
        TL.h('div', { class: 'dialog-actions' }, buttons)
      ]);

      var overlay = TL.h('div', {
        class: 'overlay',
        onmousedown: function (event) {
          if (event.target === overlay) close(dismiss);
        }
      }, box);

      function onKey(event) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close(dismiss);
        }
      }

      function close(value) {
        document.removeEventListener('keydown', onKey, true);
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        openCount--;
        if (previousFocus && previousFocus.focus) {
          try { previousFocus.focus(); } catch (err) { /* 元素可能已被重绘掉 */ }
        }
        resolve(value);
      }

      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(overlay);
      openCount++;

      if (typeof opts.onOpen === 'function') opts.onOpen(box, close);

      var focusTarget = box.querySelector('[data-autofocus]') ||
        box.querySelector('.btn-primary') || buttons[0];
      if (focusTarget) focusTarget.focus();
    });
  }

  /** 确认框，返回 Promise<boolean> */
  function confirm(message, opts) {
    opts = opts || {};
    return dialog({
      title: opts.title || '请确认',
      content: TL.h('p', { class: 'dialog-text' }, message),
      actions: [
        { label: opts.cancelLabel || '取消', value: false },
        { label: opts.okLabel || '确定', value: true, primary: !opts.danger, danger: !!opts.danger }
      ],
      dismissValue: false
    });
  }

  /** 提示框，只有一个「知道了」 */
  function alert(title, message) {
    return dialog({
      title: title,
      content: TL.h('p', { class: 'dialog-text' }, message),
      actions: [{ label: '知道了', value: true, primary: true }],
      dismissValue: true
    });
  }

  /**
   * 轻提示：屏幕下方短暂显示一条消息。
   * opts = {kind, action: {label, onClick}, duration}
   * 带 action 时会多一个按钮（用于「已删除… · 撤销」这类可挽回的操作），
   * 这种提示停留得更久，而且能被点到（见 app.css 的 .toast-has-action）。
   */
  var toastTimer = null;
  function toast(message, opts) {
    var el = document.getElementById('toast');
    if (!el) return;
    if (typeof opts === 'string') opts = { kind: opts };   // 兼容旧写法 toast(text, 'warn')
    opts = opts || {};
    var kind = opts.kind || '';
    var action = opts.action || null;
    var duration = opts.duration || (action ? TL.UNDO_TOAST_MS : 3200);

    TL.clear(el);
    el.appendChild(TL.h('span', { class: 'toast-text' }, message));
    if (action) {
      el.appendChild(TL.h('button', {
        class: 'toast-action',
        type: 'button',
        onclick: function () {
          hide();
          if (action.onClick) action.onClick();
        }
      }, action.label || '撤销'));
    }
    el.className = 'toast is-visible' + (kind ? ' toast-' + kind : '') +
      (action ? ' toast-has-action' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hide, duration);
  }

  function hide() {
    var el = document.getElementById('toast');
    if (!el) return;
    el.className = 'toast';
  }

  TL.ui = {
    dialog: dialog,
    confirm: confirm,
    alert: alert,
    toast: toast,
    hideToast: hide,
    get openCount() { return openCount; }
  };
})(window);
