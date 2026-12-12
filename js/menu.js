/* 右键菜单：画布上对节点、轴、空白处的操作。
 * 菜单项由调用方给出，这里只负责显示、定位、键盘和关闭。 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var menu = null;

  function close() {
    if (!menu) return;
    if (menu.parentNode) menu.parentNode.removeChild(menu);
    menu = null;
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onOutside, true);
  }

  function onKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    var buttons = menu ? Array.prototype.slice.call(menu.querySelectorAll('.menu-item')) : [];
    if (!buttons.length) return;
    var at = buttons.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      buttons[(at + 1) % buttons.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      buttons[(at - 1 + buttons.length) % buttons.length].focus();
    }
  }

  function onOutside(event) {
    if (menu && !menu.contains(event.target)) close();
  }

  /**
   * 在 (x, y) 打开菜单。items = [{label, hint?, action?, disabled?, separator?, danger?}]
   */
  function open(x, y, items) {
    close();
    var usable = (items || []).filter(Boolean);
    if (!usable.length) return;

    menu = TL.h('div', { class: 'menu', role: 'menu' },
      usable.map(function (item) {
        if (item.separator) return TL.h('div', { class: 'menu-separator' });
        return TL.h('button', {
          class: 'menu-item' + (item.danger ? ' menu-item-danger' : ''),
          type: 'button',
          role: 'menuitem',
          disabled: !!item.disabled,
          onclick: function () {
            close();
            if (item.action) item.action();
          }
        }, [
          TL.h('span', { class: 'menu-label' }, item.label),
          item.hint ? TL.h('span', { class: 'menu-hint' }, item.hint) : null
        ]);
      }));

    document.body.appendChild(menu);

    // 贴边时往里收，不让菜单跑出窗口
    var rect = menu.getBoundingClientRect();
    var left = Math.min(x, window.innerWidth - rect.width - 8);
    var top = Math.min(y, window.innerHeight - rect.height - 8);
    menu.style.left = Math.max(8, left) + 'px';
    menu.style.top = Math.max(8, top) + 'px';

    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onOutside, true);

    var first = menu.querySelector('.menu-item:not(:disabled)');
    if (first) first.focus();
  }

  /** 针对一个节点的菜单项 */
  function itemsFor(store, nodeId) {
    var node = store.findNode(nodeId);
    if (!node) return [];
    var ids = store.selectedIds();
    if (ids.indexOf(nodeId) < 0) ids = [nodeId];
    var many = ids.length > 1;
    var hasKids = node.children.length > 0;

    return [
      { label: many ? '在后面新增节点' : '在后面新增同级节点', hint: '回车',
        action: function () { TL.actions.addAfter(nodeId); } },
      { label: '在前面插入同级节点',
        action: function () { TL.actions.addBefore(nodeId); } },
      { label: '新增子节点', hint: 'Tab',
        action: function () { TL.actions.addChild(nodeId); } },
      { separator: true },
      { label: many ? '复制 ' + ids.length + ' 个节点' : '复制', hint: 'Ctrl+C',
        action: function () { TL.actions.copy(); } },
      { label: many ? '剪切 ' + ids.length + ' 个节点' : '剪切', hint: 'Ctrl+X',
        action: function () { TL.actions.cut(); } },
      { label: many ? '原地复制 ' + ids.length + ' 个节点' : '原地复制', hint: 'Ctrl+D',
        action: function () { TL.actions.duplicate(); } },
      { label: '复制节点链接',
        action: function () { TL.actions.copyNodeLink(nodeId); } },
      { label: '粘贴节点链接', disabled: !TL.actions.linkClipboard,
        action: function () { TL.actions.pasteNodeLink(nodeId); } },
      { separator: true },
      { label: '添加图片…',
        action: function () { TL.importer.importMedia(nodeId, 'image/*'); } },
      { label: '添加视频 / 音频…',
        action: function () { TL.importer.importMedia(nodeId, 'video/*,audio/*'); } },
      { separator: true },
      { label: node.collapsed ? '展开' : '折叠', disabled: !hasKids,
        action: function () { store.toggleCollapse(nodeId); } },
      { separator: true },
      { label: '在后面粘贴', hint: 'Ctrl+V', disabled: !store.clipboard,
        action: function () { TL.actions.paste({ nodeId: nodeId }); } },
      { separator: true },
      { label: many ? '删除 ' + ids.length + ' 个节点' : '删除', hint: 'Delete', danger: true,
        action: function () { TL.actions.remove(); } }
    ];
  }

  /** 时间轴标题上的菜单项 */
  function itemsForAxis(store, axisId) {
    var found = store.findAxis(axisId);
    if (!found) return [];
    return [
      { label: '在末尾新增节点',
        action: function () { store.addNodeToAxis(axisId); } },
      { label: '在末尾粘贴', hint: 'Ctrl+V', disabled: !store.clipboard,
        action: function () { TL.actions.paste({ axisId: axisId }); } },
      { separator: true },
      { label: '重命名', action: function () { TL.actions.focusAxisTitle(axisId); } }
    ];
  }

  /** 画布空白处的菜单项 */
  function itemsForCanvas(store) {
    var page = store.activePage();
    return [
      { label: '新增时间轴', action: function () { store.addAxis(page.id); } },
      { label: '新增页面', action: function () { store.addPage(); } },
      { separator: true },
      { label: '全部选中', hint: 'Ctrl+A', action: function () { store.selectAll(); } },
      { label: '在主时间轴末尾粘贴', hint: 'Ctrl+V', disabled: !store.clipboard,
        action: function () { TL.actions.paste({ axisId: page.axes[0].id }); } }
    ];
  }

  TL.menu = {
    open: open,
    close: close,
    itemsFor: itemsFor,
    itemsForAxis: itemsForAxis,
    itemsForCanvas: itemsForCanvas,
    get isOpen() { return !!menu; }
  };
})(window);
