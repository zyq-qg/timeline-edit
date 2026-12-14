/* 链接：生成显示文字、点击后的跳转。
 *
 * 四种链接：
 *   web  外部网址，新标签页打开
 *   node 项目里的另一个节点，定位过去
 *   axis 项目里的一条时间轴，定位过去
 *   file 本地文件或文件夹路径，交给浏览器去打开
 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  function nodePath(store, nodeId) {
    var names = [];
    var guard = 0;
    var current = nodeId;
    while (current && guard++ < 200) {
      var node = store.findNode(current);
      if (!node) break;
      names.unshift(node.title || '未命名节点');
      var loc = store.locate(current);
      current = loc ? loc.parentId : null;
    }
    return names.join(' › ');
  }

  /** 链接没有标签时显示的文字 */
  function describe(store, link) {
    if (link.type === 'web') {
      return link.target.replace(/^https?:\/\//, '').replace(/\/$/, '');
    }
    if (link.type === 'file') {
      return link.target.split(/[\\/]/).filter(Boolean).pop() || link.target;
    }
    if (link.type === 'node') {
      var node = store.findNode(link.target);
      return node ? (node.title || '未命名节点') : '已失效的节点';
    }
    if (link.type === 'axis') {
      var found = store.findAxis(link.target);
      return found ? (found.axis.title || '未命名时间轴') : '已失效的时间轴';
    }
    return link.target;
  }

  /**
   * 把某个节点带到眼前：切页 → 展开沿途折叠的祖先 → 选中 → 滚进视野。
   * 节点链接、搜索结果都走这一套，避免两处逻辑各写一遍又慢慢长歪。
   * 返回 false 表示节点不存在。
   */
  function gotoNode(store, nodeId, opts) {
    opts = opts || {};
    if (!store.findNode(nodeId)) return false;
    var loc = store.locate(nodeId);
    if (loc) {
      var found = store.findAxis(loc.axisId);
      // 目标在别的页面上时先切过去。findAxis 返回的是 {page, axis, index}，
      // 没有 kind 字段，判断要落在 found.page 上。
      if (found && found.page.id !== store.project.settings.activePage) {
        store.setActivePage(found.page.id);
      }
    }
    // 把沿途折叠的祖先展开，否则看不见目标
    var changed = false;
    var cursor = loc ? loc.parentId : null;
    while (cursor && store.findNode(cursor)) {
      if (store.findNode(cursor).collapsed) {
        store.toggleCollapse(cursor);
        changed = true;
      }
      var parentLoc = store.locate(cursor);
      cursor = parentLoc ? parentLoc.parentId : null;
    }
    store.select(nodeId);
    if (changed || loc) {
      TL.bus.emit('focus-node', { nodeId: nodeId, from: opts.from || null });
    }
    return true;
  }

  /** 跳到链接指向的地方 */
  function follow(store, link, fromNodeId) {
    if (link.type === 'web') {
      var url = /^https?:\/\//i.test(link.target) ? link.target : 'https://' + link.target;
      window.open(url, '_blank', 'noopener');
      return;
    }

    if (link.type === 'file') {
      // 浏览器对本地路径的限制很严：多数情况下只会当成下载或直接打开
      TL.ui.dialog({
        title: '本地路径',
        content: [
          TL.h('p', { class: 'dialog-text' }, link.target),
          TL.h('p', { class: 'dialog-hint' },
            '浏览器出于安全考虑，不允许网页直接打开本地文件。' +
            '请复制上面的路径，到资源管理器或对应程序里打开。')
        ],
        actions: [
          { label: '复制路径', value: 'copy', primary: true },
          { label: '关闭', value: null }
        ],
        dismissValue: null
      }).then(function (result) {
        if (result !== 'copy') return;
        var text = link.target;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () {
            TL.ui.toast('已复制路径');
          }).catch(function () { fallbackCopy(text); });
        } else {
          fallbackCopy(text);
        }
      });
      return;
    }

    if (link.type === 'node') {
      if (!gotoNode(store, link.target, { from: fromNodeId })) {
        TL.ui.toast('链接指向的节点已不存在', 'warn');
      }
      return;
    }

    if (link.type === 'axis') {
      var found = store.findAxis(link.target);
      if (!found) {
        TL.ui.toast('链接指向的时间轴已不存在', 'warn');
        return;
      }
      if (found.page.id !== store.project.settings.activePage) {
        store.setActivePage(found.page.id);
      }
      store.select(null, link.target);
      TL.bus.emit('focus-axis', { axisId: link.target });
    }
  }

  function fallbackCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand('copy');
      TL.ui.toast('已复制路径');
    } catch (err) {
      TL.ui.toast('复制失败，请手动选中路径', 'error');
    }
    document.body.removeChild(area);
  }

  /** 链接类型的选择项（给面板的下拉框用） */
  function typeOptions() {
    return [
      { value: 'web', label: '网页' },
      { value: 'node', label: '节点' },
      { value: 'axis', label: '时间轴' },
      { value: 'file', label: '本地文件' }
    ];
  }

  TL.links = {
    describe: describe,
    follow: follow,
    gotoNode: gotoNode,
    nodePath: nodePath,
    typeOptions: typeOptions
  };
})(window);
