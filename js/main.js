/* 装配：状态订阅、顶栏、页面标签、状态栏、快捷键、文件拖入、打印视图。 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var store = TL.store = TL.createStore();
  var canvas = document.getElementById('canvas');
  var panel = document.getElementById('panel');
  var tabs = document.getElementById('page-tabs');
  var status = document.getElementById('status');
  var printPreview = document.getElementById('print-preview');
  var printRoot = document.getElementById('print-root');
  var printScope = null;
  var links = null;
  var linkClipboard = null;   // 「复制节点链接」留下的引用
  var pageRename = null;      // 正在进行的页面标签改名：它的 finish 函数

  var els = {
    projectName: document.getElementById('project-name'),
    btnNew: document.getElementById('btn-new'),
    btnOpen: document.getElementById('btn-open'),
    btnSave: document.getElementById('btn-save'),
    btnSaveAs: document.getElementById('btn-save-as'),
    btnUndo: document.getElementById('btn-undo'),
    btnRedo: document.getElementById('btn-redo'),
    btnVertical: document.getElementById('btn-vertical'),
    btnHorizontal: document.getElementById('btn-horizontal'),
    selConnector: document.getElementById('sel-connector'),
    btnPrint: document.getElementById('btn-print'),
    btnPrintBack: document.getElementById('btn-print-back'),
    btnPrintPng: document.getElementById('btn-print-png'),
    btnPrintGo: document.getElementById('btn-print-go')
  };

  // 连接线样式下拉：选项来自 namespace.js 的 TL.CONNECTOR_STYLES
  TL.CONNECTOR_STYLES.forEach(function (style) {
    els.selConnector.appendChild(TL.h('option', { value: style.id }, style.label));
  });

  /* ------------------------------------------------------------------ */
  /* 渲染                                                                */
  /* ------------------------------------------------------------------ */

  /**
   * 页面标签就地改名：把标签换成输入框，回车或失焦提交，Esc 取消。
   * 与节点改名的手感一致，但改的是页面标题。
   */
  function beginPageRename(pageId, labelEl) {
    var page = store.findPage(pageId);
    if (!page || !labelEl || !labelEl.parentNode) return;
    if (pageRename) pageRename(true);

    var input = TL.h('input', {
      class: 'rename-input tab-rename',
      type: 'text',
      value: page.title,
      placeholder: '页面名称'
    });
    var done = false;

    function finish(save) {
      if (done) return false;
      done = true;
      if (pageRename === finish) pageRename = null;
      var value = input.value.trim();
      var changed = false;
      if (save && value && value !== page.title && store.findPage(pageId)) {
        store.setPageTitle(pageId, value);
        changed = true;
      }
      // setPageTitle 会触发重绘；没改动时手动换回标签
      if (input.parentNode) {
        var fresh = store.findPage(pageId);
        labelEl.textContent = (fresh && fresh.title) || '未命名页面';
        input.parentNode.replaceChild(labelEl, input);
      }
      return changed;
    }

    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); finish(true); }
      if (event.key === 'Escape') { event.preventDefault(); finish(false); }
      event.stopPropagation();
    });
    input.addEventListener('blur', function () { finish(true); });
    input.addEventListener('contextmenu', function (event) { event.stopPropagation(); });
    pageRename = finish;
    labelEl.parentNode.replaceChild(input, labelEl);
    input.focus();
    input.select();
  }

  function renderTabs() {
    TL.clear(tabs);
    pageRename = null;
    var project = store.project;
    project.pages.forEach(function (page) {
      var active = page.id === project.settings.activePage;
      var label = TL.h('button', {
        class: 'tab-label',
        type: 'button',
        title: page.title + '（双击改名，右键更多操作）',
        onclick: function () { store.setActivePage(page.id); },
        ondblclick: function (event) {
          event.preventDefault();
          event.stopPropagation();
          beginPageRename(page.id, label);
        }
      }, page.title || '未命名页面');

      var tab = TL.h('div', { class: 'tab' + (active ? ' is-active' : '') }, [
        label,
        project.pages.length > 1 && active ? TL.h('button', {
          class: 'tab-close',
          type: 'button',
          title: '删除这个页面',
          'aria-label': '删除页面「' + page.title + '」',
          onclick: function () { actions.deletePage(page.id); }
        }, '×') : null
      ]);

      // 右键标签：重命名 / 新增页面 / 删除页面
      tab.addEventListener('contextmenu', function (event) {
        event.preventDefault();
        event.stopPropagation();
        var items = [
          { label: '重命名页面', action: function () { beginPageRename(page.id, label); } },
          { label: '新增页面', action: function () { store.addPage(); } },
          { separator: true },
          { label: '删除页面', danger: true, disabled: project.pages.length <= 1,
            action: function () { actions.deletePage(page.id); } }
        ];
        TL.menu.open(event.clientX, event.clientY, items);
      });

      tabs.appendChild(tab);
    });
    tabs.appendChild(TL.h('button', {
      class: 'tab-add',
      type: 'button',
      title: '新增页面',
      'aria-label': '新增页面',
      onclick: function () { store.addPage(); }
    }, '＋'));
  }

  function renderToolbar(info) {
    els.btnUndo.disabled = !info.canUndo;
    els.btnRedo.disabled = !info.canRedo;
    var view = store.project.settings.view;
    els.btnVertical.classList.toggle('is-active', view === 'vertical');
    els.btnHorizontal.classList.toggle('is-active', view === 'horizontal');
    els.btnVertical.setAttribute('aria-pressed', String(view === 'vertical'));
    els.btnHorizontal.setAttribute('aria-pressed', String(view === 'horizontal'));
    els.selConnector.value = TL.connectorStyle(store.project.settings.connector);
    var name = TL.fsio.fileName;
    els.projectName.textContent = store.project.meta.title || '未命名项目';
    els.projectName.title = name ? '当前文件：' + name : '尚未保存到文件';
  }

  function renderStatus(info) {
    var project = store.project;
    var page = store.activePage();
    var axisCount = project.pages.reduce(function (sum, p) { return sum + p.axes.length; }, 0);
    var missing = TL.assets.missing(project).length;
    var parts = [
      project.pages.length + ' 页',
      axisCount + ' 条时间轴',
      store.nodeCount() + ' 个节点',
      '本页 ' + page.axes.length + ' 条轴'
    ];
    if (missing) parts.push(missing + ' 个素材未关联');
    parts.push(info.dirty ? '已修改，尚未保存' : '已保存');
    if (TL.fsio.fileName) parts.push(TL.fsio.fileName);
    status.textContent = parts.join(' · ');
    status.classList.toggle('is-dirty', !!info.dirty);
  }

  function renderCanvas() {
    if (store.project.settings.view === 'horizontal') {
      TL.viewHorizontal.render(store, canvas);
    } else {
      TL.viewVertical.render(store, canvas);
    }
  }

  var lastInfo = { canUndo: false, canRedo: false, dirty: false, origin: 'init' };

  function render(info) {
    info = info || lastInfo;
    // 有正在进行的就地改名：先把输入框里的内容存掉。
    // 存进去会触发一次新的渲染（带着最新的撤销状态），这次旧的渲染就不用再做了。
    if (TL.commitRename && TL.commitRename()) return;
    lastInfo = info;
    renderCanvas();
    if (links) links.refresh();
    renderTabs();
    renderToolbar(info);
    renderStatus(info);
    // 在面板里打字时不重建面板，否则输入框会失去焦点
    if (info.origin !== 'panel') {
      TL.panel.render(store, panel);
    }
  }

  /* ------------------------------------------------------------------ */
  /* 动作                                                                */
  /* ------------------------------------------------------------------ */

  function isAbort(err) {
    return err && (err.name === 'AbortError' || err.name === 'NotAllowedError');
  }

  function reportError(title, err) {
    console.error(err);
    return TL.ui.alert(title, (err && err.message) || String(err));
  }

  function confirmDiscard(what) {
    if (!store.isDirty()) return Promise.resolve(true);
    return TL.ui.confirm('当前项目有尚未保存的修改，' + what + '会丢失这些修改。', {
      title: '放弃未保存的修改？',
      okLabel: '放弃修改',
      cancelLabel: '返回',
      danger: true
    });
  }

  function focusPanelTitle() {
    var input = panel.querySelector('.field .input');
    if (input) { input.focus(); input.select(); }
  }

  /** 当前选中的节点 ID（没有选中时返回空数组） */
  function selectionIds() {
    return store.selectedIds();
  }

  var actions = TL.actions = {
    refresh: function () { render(); },

    newProject: function () {
      return confirmDiscard('新建项目').then(function (ok) {
        if (!ok) return null;
        TL.fsio.reset();
        store.reset();
        TL.ui.toast('已新建空白项目');
        return null;
      });
    },

    open: function () {
      return confirmDiscard('打开别的项目').then(function (ok) {
        if (!ok) return null;
        return TL.fsio.open(store).then(function (result) {
          if (result) actions.announceLoad(result);
          return null;
        }).catch(function (err) {
          if (!isAbort(err)) reportError('打开失败', err);
          return null;
        });
      });
    },

    openFile: function (file) {
      return confirmDiscard('打开别的项目').then(function (ok) {
        if (!ok) return null;
        return TL.fsio.openFile(store, file).then(function (result) {
          actions.announceLoad(result);
          return null;
        }).catch(function (err) { return reportError('打开失败', err); });
      });
    },

    announceLoad: function (result) {
      var lines = [];
      if (result.warnings && result.warnings.length) lines = lines.concat(result.warnings);
      if (result.missing) {
        lines.push('有 ' + result.missing + ' 个素材需要重新关联（右侧面板 → 重新关联缺失素材）');
      }
      if (lines.length) {
        return TL.ui.alert('项目已打开，但有几点需要知道', lines.join('\n'));
      }
      TL.ui.toast('已打开 ' + (result.name || '项目'));
      return Promise.resolve();
    },

    save: function () {
      return TL.fsio.save(store).then(function (result) {
        store.markSaved();
        actions.announceSave(result);
        return null;
      }).catch(function (err) {
        if (!isAbort(err)) reportError('保存失败', err);
        return null;
      });
    },

    saveAs: function () {
      // 另存为时给一次机会，把本次会话里已关联的路径素材收进新文件
      var linkedPath = Object.keys(store.project.assets).filter(function (id) {
        var asset = store.project.assets[id];
        return asset.mode === 'path' && TL.assets.has(id);
      });

      var ask = linkedPath.length
        ? TL.ui.dialog({
            title: '另存为',
            content: TL.h('p', { class: 'dialog-text' },
              '有 ' + linkedPath.length + ' 个素材是「只存路径」。要把它们一并收进这个新文件吗？' +
              '收进后新文件不依赖素材原位置，但体积会变大。'),
            actions: [
              { label: '取消', value: null },
              { label: '保持路径', value: 'keep' },
              { label: '收进文件', value: 'embed', primary: true }
            ],
            dismissValue: null
          })
        : Promise.resolve('keep');

      return ask.then(function (choice) {
        if (!choice) return null;
        if (choice === 'embed') store.embedPathAssets(linkedPath);
        return TL.fsio.saveAs(store).then(function (result) {
          store.markSaved();
          actions.announceSave(result);
          return null;
        }).catch(function (err) {
          if (!isAbort(err)) reportError('保存失败', err);
          return null;
        });
      });
    },

    announceSave: function (result) {
      var message = result.mode === 'handle'
        ? '已保存到 ' + result.name
        : '已下载 ' + result.name + '（当前浏览器不支持直接写回原文件）';
      if (result.skipped) {
        message += '；有 ' + result.skipped + ' 个嵌入素材本次会话里没有内容，未写入';
      }
      TL.ui.toast(message, result.skipped ? 'warn' : '');
    },

    /* ---------------- 节点与批量操作 ---------------- */

    addAfter: function (nodeId) {
      var id = store.addSibling(nodeId);
      if (id) focusPanelTitle();
    },

    addBefore: function (nodeId) {
      var id = store.addSiblingBefore(nodeId);
      if (id) focusPanelTitle();
    },

    addChild: function (nodeId) {
      var id = store.addChild(nodeId);
      if (id) focusPanelTitle();
    },

    remove: function () {
      var ids = selectionIds();
      if (!ids.length) return;
      var count = ids.reduce(function (sum, id) {
        return sum + store.subtreeIds(id).length;
      }, 0);
      store.deleteNodes(ids);
      TL.ui.toast('已删除 ' + count + ' 个节点，按 Ctrl+Z 可撤销');
    },

    copy: function () {
      var ids = selectionIds();
      if (!ids.length) { TL.ui.toast('先选中要复制的节点'); return; }
      var tops = store.copyNodes(ids);
      TL.ui.toast('已复制 ' + tops.length + ' 个节点');
    },

    cut: function () {
      var ids = selectionIds();
      if (!ids.length) { TL.ui.toast('先选中要剪切的节点'); return; }
      var tops = store.cutNodes(ids);
      TL.ui.toast('已剪切 ' + tops.length + ' 个节点，按 Ctrl+Z 可撤销');
    },

    duplicate: function () {
      var ids = selectionIds();
      if (!ids.length) { TL.ui.toast('先选中要复制的节点'); return; }
      var made = store.duplicateNodes(ids);
      TL.ui.toast('已原地复制 ' + made.length + ' 个节点');
    },

    paste: function (target) {
      if (!store.clipboard) { TL.ui.toast('剪贴板是空的'); return; }
      var result = store.paste(target);
      if (!result) { TL.ui.toast('没有可以粘贴的位置', 'warn'); return; }
      var message = '已粘贴 ' + result.ids.length + ' 个节点';
      if (result.missingAssets.length) {
        message += '；其中 ' + result.missingAssets.length + ' 个素材的记录一并带入';
      }
      TL.ui.toast(message);
    },

    /** 复制一个指向该节点的链接引用，之后可以在别的节点上粘贴成链接 */
    copyNodeLink: function (nodeId) {
      var node = store.findNode(nodeId);
      if (!node) return;
      linkClipboard = { type: 'node', target: nodeId, label: node.title || '未命名节点' };
      TL.ui.toast('已复制节点链接，在另一个节点上右键选「粘贴节点链接」');
    },

    /** 把复制的节点链接挂到目标节点上 */
    pasteNodeLink: function (nodeId) {
      if (!linkClipboard) { TL.ui.toast('还没有复制节点链接'); return; }
      if (linkClipboard.target === nodeId) {
        TL.ui.toast('不能链接到节点自己', 'warn');
        return;
      }
      if (!store.addLink(nodeId, linkClipboard)) {
        TL.ui.toast('这个节点已经有指向它的链接了', 'warn');
        return;
      }
      TL.ui.toast('已添加指向「' + linkClipboard.label + '」的链接');
    },

    get linkClipboard() { return linkClipboard; },

    focusAxisTitle: function (axisId) {
      store.select(null, axisId);
      var input = panel.querySelector('.field .input');
      if (input) { input.focus(); input.select(); }
    },

    deletePage: function (pageId) {
      var page = store.findPage(pageId);
      if (!page || store.project.pages.length <= 1) return;
      var count = page.axes.reduce(function (sum, axis) {
        return axis.nodes.reduce(function (n, nid) {
          return n + store.subtreeIds(nid).length;
        }, sum);
      }, 0);
      TL.ui.confirm('删除页面「' + page.title + '」' +
        (count ? '及其 ' + count + ' 个节点' : '') + '？按 Ctrl+Z 可以撤销。', {
        title: '删除页面', okLabel: '删除', danger: true
      }).then(function (ok) {
        if (ok) store.deletePage(pageId);
      });
    },

    /* ---------------- 打印视图 ---------------- */

    openPrint: function () {
      var page = store.activePage();
      var selectedNode = store.selection.nodeId && store.findNode(store.selection.nodeId)
        ? store.selection.nodeId : null;
      var picked = {};
      var mode = 'page';

      function axisCheck(axis) {
        picked[axis.id] = true;
        return TL.h('label', { class: 'check' }, [
          TL.h('input', {
            type: 'checkbox',
            checked: true,
            onchange: function (event) { picked[axis.id] = event.target.checked; }
          }),
          TL.h('span', null, axis.title + '（' + axis.nodes.length + ' 个顶层节点）')
        ]);
      }

      function radio(value, label, checked) {
        return TL.h('label', { class: 'check' }, [
          TL.h('input', {
            type: 'radio',
            name: 'print-scope',
            value: value,
            checked: !!checked,
            onchange: function () { mode = value; }
          }),
          TL.h('span', null, label)
        ]);
      }

      var nodeChoice = selectedNode ? radio('node',
        '只导出选中的节点「' + (store.findNode(selectedNode).title || '未命名节点') + '」及其子节点') : null;

      return TL.ui.dialog({
        title: '打印视图',
        wide: true,
        content: [
          TL.h('p', { class: 'dialog-text' }, '选择要排进打印视图的内容：'),
          TL.h('div', { class: 'choice-list' }, [
            radio('page', '当前页面「' + page.title + '」的全部时间轴', true),
            radio('axes', '只导出勾选的时间轴'),
            nodeChoice
          ]),
          TL.h('div', { class: 'check-list' }, page.axes.map(axisCheck))
        ],
        actions: [
          { label: '取消', value: null },
          { label: '生成打印视图', value: 'go', primary: true }
        ],
        dismissValue: null
      }).then(function (result) {
        if (result !== 'go') return null;
        // 弹窗已经关闭，读不到里面的单选框，所以以事件里记下的 mode 为准
        if (mode === 'node' && !selectedNode) mode = 'page';

        if (mode === 'node') {
          printScope = { pageId: page.id, rootNodeId: selectedNode };
        } else if (mode === 'axes') {
          var ids = page.axes.filter(function (a) { return picked[a.id]; }).map(function (a) { return a.id; });
          if (!ids.length) {
            TL.ui.toast('至少要勾选一条时间轴', 'warn');
            return null;
          }
          printScope = { pageId: page.id, axisIds: ids };
        } else {
          printScope = { pageId: page.id };
        }
        actions.showPrint();
        return null;
      });
    },

    showPrint: function () {
      TL.viewPrint.render(store, printRoot, printScope || { pageId: store.activePage().id });
      printPreview.hidden = false;
      document.body.classList.add('is-printing');
      els.btnPrintGo.focus();
    },

    closePrint: function () {
      printPreview.hidden = true;
      document.body.classList.remove('is-printing');
    },

    /* ---------------- 导出 PNG ---------------- */

    exportPng: function () {
      if (printPreview.hidden) {
        TL.ui.toast('请先生成打印视图，再导出图片', 'warn');
        return Promise.resolve();
      }
      return TL.png.renderToPng(printRoot, { scale: 2 }).then(function (result) {
        var name = TL.safeFileName(store.project.meta.title) + '.png';
        TL.png.download(result.blob, name);
        TL.ui.toast('已导出 ' + name + '（' + result.width + '×' + result.height + '）');
        return null;
      }).catch(function (err) {
        reportError('导出图片失败', err);
        return null;
      });
    }
  };

  /* ------------------------------------------------------------------ */
  /* 事件接线                                                            */
  /* ------------------------------------------------------------------ */

  els.btnNew.addEventListener('click', actions.newProject);
  els.btnOpen.addEventListener('click', actions.open);
  els.btnSave.addEventListener('click', actions.save);
  els.btnSaveAs.addEventListener('click', actions.saveAs);
  els.btnUndo.addEventListener('click', function () { store.undo(); });
  els.btnRedo.addEventListener('click', function () { store.redo(); });
  els.btnVertical.addEventListener('click', function () { store.setView('vertical'); });
  els.btnHorizontal.addEventListener('click', function () { store.setView('horizontal'); });
  els.selConnector.addEventListener('change', function () {
    store.setConnector(els.selConnector.value);
  });
  els.btnPrint.addEventListener('click', actions.openPrint);
  els.btnPrintBack.addEventListener('click', actions.closePrint);
  els.btnPrintPng.addEventListener('click', actions.exportPng);
  els.btnPrintGo.addEventListener('click', function () { window.print(); });

  // 点画布空白处取消选中；右键空白处给出页面级菜单
  canvas.addEventListener('click', function () { store.select(null); });
  canvas.addEventListener('contextmenu', function (event) {
    event.preventDefault();
    TL.menu.open(event.clientX, event.clientY, TL.menu.itemsForCanvas(store));
  });

  // 链接跳转后把目标滚到视野里
  TL.bus.on('focus-node', function (payload) {
    var card = canvas.querySelector('li.node[data-node-id="' + payload.nodeId + '"] .node-card');
    if (card && card.scrollIntoView) {
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  });
  TL.bus.on('focus-axis', function (payload) {
    var axis = canvas.querySelector('.axis[data-axis-id="' + payload.axisId + '"]');
    if (axis && axis.scrollIntoView) axis.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  // 面板里的单行输入框按回车：提交并把焦点还给页面，方便接着按回车加下一个节点
  panel.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' || event.target.tagName !== 'INPUT') return;
    event.preventDefault();
    event.target.blur();
  });

  function inField(event) {
    var el = event.target;
    if (!el || !el.tagName) return false;
    return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ||
      el.tagName === 'SELECT' || el.isContentEditable;
  }

  document.addEventListener('keydown', function (event) {
    if (TL.ui.openCount > 0 || TL.player.isOpen) return;
    var mod = event.ctrlKey || event.metaKey;
    var key = event.key.toLowerCase();

    if (TL.menu.isOpen) return;   // 菜单自己处理方向键和 Esc

    if (!printPreview.hidden) {
      if (event.key === 'Escape') { event.preventDefault(); actions.closePrint(); }
      if (mod && key === 'p') { event.preventDefault(); window.print(); }
      return;
    }

    if (mod && key === 's') {
      event.preventDefault();
      if (event.shiftKey) actions.saveAs(); else actions.save();
      return;
    }
    if (mod && key === 'o') { event.preventDefault(); actions.open(); return; }
    if (mod && key === 'p') { event.preventDefault(); actions.openPrint(); return; }
    if (mod && key === 'n') { event.preventDefault(); actions.newProject(); return; }

    if (inField(event)) return;   // 输入框里交给浏览器自己处理

    if (mod && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) store.redo(); else store.undo();
      return;
    }
    if (mod && key === 'y') { event.preventDefault(); store.redo(); return; }

    if (mod && key === 'a') { event.preventDefault(); store.selectAll(); return; }
    if (mod && key === 'c') { event.preventDefault(); actions.copy(); return; }
    if (mod && key === 'x') { event.preventDefault(); actions.cut(); return; }
    if (mod && key === 'd') { event.preventDefault(); actions.duplicate(); return; }
    if (mod && key === 'v') {
      event.preventDefault();
      // 有选中节点就贴在它后面，否则贴到当前轴末尾
      var sel = store.selection;
      if (sel.nodeId && store.findNode(sel.nodeId)) actions.paste({ nodeId: sel.nodeId });
      else if (sel.axisId) actions.paste({ axisId: sel.axisId });
      else actions.paste({ axisId: store.activePage().axes[0].id });
      return;
    }

    var nodeId = store.selection.nodeId;
    if (event.key === 'Escape') {
      if (nodeId || store.selection.axisId) store.select(null);
      return;
    }
    if (!nodeId || !store.findNode(nodeId)) return;

    if (event.key === 'Enter') {
      event.preventDefault();
      actions.addAfter(nodeId);
    } else if (event.key === 'Tab' && !mod && !event.altKey) {
      event.preventDefault();
      actions.addChild(nodeId);
    } else if (event.key === 'Delete') {
      event.preventDefault();
      actions.remove();
    }
  });

  /* 从窗口外拖入文件：图片挂到节点，.zip 打开为项目 */
  function hasFiles(event) {
    var types = event.dataTransfer && event.dataTransfer.types;
    return !!types && Array.prototype.indexOf.call(types, 'Files') >= 0;
  }

  window.addEventListener('dragover', function (event) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('drop', function (event) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (!printPreview.hidden) return;
    var el = event.target;
    var nodeId = null;
    while (el && el !== document.body) {
      if (el.dataset && el.dataset.nodeId) { nodeId = el.dataset.nodeId; break; }
      el = el.parentNode;
    }
    TL.importer.handleDrop(event, nodeId);
  });

  /* 按住 Alt 滚动滚轮：改成左右方向滚动。
     监听器必须声明为非被动，否则 preventDefault 无效，页面会跟着上下滚。 */
  function altWheelToHorizontal(event) {
    if (!event.altKey) return;
    var target = event.currentTarget;
    var delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (!delta) return;
    // deltaMode：0 像素、1 行、2 页；后两种换算成像素
    var unit = event.deltaMode === 1 ? 16 : (event.deltaMode === 2 ? target.clientWidth : 1);
    target.scrollLeft += delta * unit;
    // 只要按着 Alt 就拦下默认行为：横向已经滚到头时，浏览器不能再改成上下滚
    event.preventDefault();
  }
  canvas.addEventListener('wheel', altWheelToHorizontal, { passive: false });
  panel.addEventListener('wheel', altWheelToHorizontal, { passive: false });

  /* 按住 Alt 时给 body 加 is-alt：悬停卡片才出现加号（见 app.css）。
     键盘事件负责即时切换；鼠标事件再核对一次，防止漏掉 keyup 后一直停在「按住」状态。
     单独按 Alt 的默认行为（浏览器把焦点移到菜单按钮上）要拦掉，否则松开 Alt 后页面收不到按键。 */
  function setAlt(on) {
    on = !!on;
    if (document.body.classList.contains('is-alt') === on) return;
    document.body.classList.toggle('is-alt', on);
  }
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Alt') {
      setAlt(true);
      event.preventDefault();
    } else if (!event.altKey) {
      setAlt(false);
    }
  }, true);
  document.addEventListener('keyup', function (event) {
    if (event.key !== 'Alt') return;
    setAlt(false);
    event.preventDefault();
  }, true);
  window.addEventListener('blur', function () { setAlt(false); });
  ['mousemove', 'mousedown', 'wheel'].forEach(function (type) {
    document.addEventListener(type, function (event) { setAlt(event.altKey); }, true);
  });

  // 关页面前提醒未保存的修改
  window.addEventListener('beforeunload', function (event) {
    if (!store.isDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  });

  // 浏览器菜单里的打印：保证打印区域里一定有内容。
  // 菜单打印不会触发页面里的快捷键分支，所以这里直接按当前范围生成。
  window.addEventListener('beforeprint', function () {
    if (!printPreview.hidden) return;
    TL.viewPrint.render(store, printRoot, printScope || { pageId: store.activePage().id });
  });

  /* ------------------------------------------------------------------ */

  TL.dnd.install(canvas, store);
  links = TL.connectors.install(canvas, store);
  store.subscribe(render);
  render();
})(window);
