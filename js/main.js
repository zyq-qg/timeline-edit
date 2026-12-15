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
    btnDrafts: document.getElementById('btn-drafts'),
    btnUndo: document.getElementById('btn-undo'),
    btnRedo: document.getElementById('btn-redo'),
    btnSearch: document.getElementById('btn-search'),
    btnVertical: document.getElementById('btn-vertical'),
    btnHorizontal: document.getElementById('btn-horizontal'),
    selConnector: document.getElementById('sel-connector'),
    btnZoomOut: document.getElementById('btn-zoom-out'),
    btnZoomIn: document.getElementById('btn-zoom-in'),
    btnZoomReset: document.getElementById('btn-zoom-reset'),
    btnZoomFit: document.getElementById('btn-zoom-fit'),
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
    // 按钮 title 里带上「下一步会撤销 / 重做什么」，省得用户靠猜
    els.btnUndo.title = info.canUndo && info.undoLabel
      ? '撤销「' + info.undoLabel + '」（Ctrl+Z）'
      : '撤销（Ctrl+Z）';
    els.btnRedo.title = info.canRedo && info.redoLabel
      ? '重做「' + info.redoLabel + '」（Ctrl+Y）'
      : '重做（Ctrl+Y）';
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
    // 上次主动保存的时刻：只给时间，不给日期，状态栏空间有限
    var savedAt = TL.formatTime(store.lastSavedAt);
    if (info.dirty) {
      parts.push('已修改，尚未保存');
      if (savedAt) parts.push((store.lastSavedKind === 'draft' ? '上次存为草稿于 ' : '上次保存于 ') + savedAt);
    } else if (store.lastSavedKind === 'draft') {
      parts.push('已保存为草稿');
      if (savedAt) parts.push('草稿保存于 ' + savedAt);
    } else {
      parts.push('已保存');
      if (savedAt) parts.push('上次保存于 ' + savedAt);
    }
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
    syncZoomLabel();
  }

  /** 顶栏的百分比跟着实际缩放走 */
  function syncZoomLabel() {
    if (!els.btnZoomReset) return;
    var percent = Math.round(TL.zoom.get() * 100);
    els.btnZoomReset.textContent = percent + '%';
    els.btnZoomReset.title = percent === 100
      ? '当前 100%（Ctrl+0 恢复）'
      : '当前 ' + percent + '%，点一下恢复 100%（Ctrl+0）';
  }

  var lastInfo = {
    canUndo: false, canRedo: false, dirty: false, origin: 'init',
    undoLabel: '', redoLabel: ''
  };

  /**
   * 面板整块重建前记下「正在编辑哪个字段、光标在哪」，
   * 重建后按同样的 field 标识找回那个控件。
   *
   * 面板重建是不可避免的（折叠、撤销、切页都要重排面板），
   * 但用户正在输入时被夺走焦点是不可接受的——
   * 折一下子节点就得重新点回输入框，很难受。
   */
  function capturePanelFocus() {
    var active = document.activeElement;
    if (!active || !panel.contains(active)) return null;
    var field = active.dataset && active.dataset.field;
    if (!field) return null;
    var snapshot = { field: field, start: null, end: null, scrollTop: null };
    try {
      if (typeof active.selectionStart === 'number') {
        snapshot.start = active.selectionStart;
        snapshot.end = active.selectionEnd;
      }
      // textarea 自己的滚动位置也要保住，否则长正文会跳回开头
      if (active.tagName === 'TEXTAREA') snapshot.scrollTop = active.scrollTop;
    } catch (err) { /* 某些输入类型不支持，忽略 */ }
    return snapshot;
  }

  function restorePanelFocus(snapshot) {
    if (!snapshot) return;
    var target = panel.querySelector('[data-field="' + snapshot.field + '"]');
    if (!target) return;
    target.focus({ preventScroll: true });
    try {
      if (snapshot.start !== null && typeof target.setSelectionRange === 'function') {
        target.setSelectionRange(snapshot.start, snapshot.end);
      }
      if (snapshot.scrollTop !== null) target.scrollTop = snapshot.scrollTop;
    } catch (err) { /* 忽略 */ }
  }

  /**
   * 在可见祖先的折叠按钮旁显示「正在输入：节点名 · 字段名」。
   *
   * 为什么需要它：正在编辑的节点被祖先折叠隐藏之后，它的卡片不在画布上，
   * 用户看不到自己改的是哪个节点的什么。把提示挂到画布上仍可见的那个祖先的折叠按钮旁，
   * 视线不用跳到右侧面板。
   *
   * 只在「焦点在面板输入框里」且被编辑节点不可见时显示——没在打字就不打扰。
   */
  var FIELD_LABELS = {
    title: '标题', time: '时刻', body: '正文',
    'axis-title': '时间轴名称', 'project-title': '项目名', 'page-title': '页面名称'
  };
  var typingHint = null;

  function fieldLabelOf(field) {
    if (FIELD_LABELS[field]) return FIELD_LABELS[field];
    var media = /^media:(\d+)$/.exec(field || '');
    if (media) return '媒体说明';
    var link = /^link:(\d+):(.+)$/.exec(field || '');
    if (link) return link[2] === 'label' ? '链接文字' : '链接目标';
    return '内容';
  }

  function clearTypingHint() {
    if (typingHint && typingHint.parentNode) typingHint.parentNode.removeChild(typingHint);
    typingHint = null;
    Array.prototype.forEach.call(canvas.querySelectorAll('.is-typing'), function (el) {
      el.classList.remove('is-typing');
    });
  }

  /**
   * 「正在输入：节点名 · 字段」提示。
   *
   * 什么时候需要它：正在编辑的节点被某个祖先折叠隐藏了——它的卡片不在画布上，
   * 用户看不到自己在改哪个节点的什么。此时把提示挂到「画布上离它最近的可见祖先」的
   * 折叠按钮（.node-toggle）旁边：纵向视图在按钮右侧，横向视图在按钮正下方。
   * 被编辑的节点本身可见时（包括它只是折叠了自己的子节点）不显示，卡片上能直接看到文字。
   *
   * 多层折叠时从被编辑节点沿父链向上找，第一个在画布上找得到的祖先就是挂载点。
   *
   * 焦点判断：焦点在面板输入框里时显示；用户用鼠标点折叠按钮时，
   * 按钮的 mousedown 已阻止抢焦点（见 view-common.js 的 node-toggle），
   * 所以点完按钮焦点仍在输入框里，提示照常显示。
   */
  function syncTypingHint() {
    clearTypingHint();
    var active = document.activeElement;
    if (!active || !panel.contains(active)) return;
    var field = active.dataset && active.dataset.field;
    if (!field) return;

    var nodeId = store.selection.nodeId;
    if (!nodeId) return;
    var node = store.findNode(nodeId);
    if (!node) return;

    // 被编辑节点自己在画布上可见：不显示提示
    if (canvas.querySelector('li.node[data-node-id="' + nodeId + '"]')) return;

    // 向上找第一个仍在画布上的祖先（它的折叠隐藏了被编辑节点）
    var loc = store.locate(nodeId);
    var parentId = loc && loc.parentId;
    var anchor = null;
    while (parentId) {
      var found = canvas.querySelector('li.node[data-node-id="' + parentId + '"]');
      if (found) { anchor = found; break; }
      var parentLoc = store.locate(parentId);
      parentId = parentLoc && parentLoc.parentId;
    }
    if (!anchor) return;
    var anchorCard = anchor.querySelector('.node-card');
    if (!anchorCard) return;
    var toggle = anchorCard.querySelector('.node-edge > .node-toggle');
    if (!toggle) return;

    anchorCard.classList.add('is-typing');
    // 提示文字带上正在编辑的节点名，多层折叠时也能一眼看出改的是哪一个
    var name = node.title || '未命名节点';
    typingHint = TL.h('span', { class: 'typing-hint', title: name + ' · ' + fieldLabelOf(field) },
      '正在输入：' + name + ' · ' + fieldLabelOf(field));
    // 放进祖先的按钮位（.node-edge），让它相对那个折叠按钮定位
    toggle.parentNode.appendChild(typingHint);
  }

  function render(info) {
    info = info || lastInfo;
    // 有正在进行的就地改名：先把输入框里的内容存掉。
    // 存进去会触发一次新的渲染（带着最新的撤销状态），这次旧的渲染就不用再做了。
    if (TL.commitRename && TL.commitRename()) return;
    lastInfo = info;

    // 面板里改文字：只换那一张卡片，不推倒整棵树。
    // 500 节点时全量重绘约 70ms/键，只换一张卡是 2ms 级别。
    //
    // 只有「只影响自己」的字段才能这么走：标题、正文、时刻都只改卡片里的文字。
    // 标记色会带进整棵子树（子孙的 --branch 跟着变），必须全量重绘。
    // patch 失败（节点在别的页面 / 折叠的子树里 / 刚被删）也退回全量重绘，
    // 正确性永远优先于速度。
    var patched = false;
    if (info.origin === 'panel' && info.nodeId && info.field !== 'color') {
      patched = TL.patchNode(store, info.nodeId, canvas);
    }
    if (!patched) renderCanvas();

    if (links) links.refresh();
    renderTabs();
    renderToolbar(info);
    renderStatus(info);
    // 在面板里打字时不重建面板，否则输入框会失去焦点
    if (info.origin !== 'panel') {
      // 重建前记住正在编辑的字段，重建后找回来
      var focusSnapshot = capturePanelFocus();
      TL.panel.render(store, panel);
      restorePanelFocus(focusSnapshot);
    }
    // 提示要跟着走：面板重建、卡片被 patch 换掉，都可能把提示冲掉
    syncTypingHint();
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

  /**
   * 真正执行删除，并给一条能点「撤销」的提示。
   * 确认框只负责问一句，删除本身统一走这里，保证提示文案和撤销入口一致。
   */
  function performDelete(ids, count) {
    store.deleteNodes(ids);
    TL.ui.toast('已删除 ' + count + ' 个节点', {
      action: { label: '撤销', onClick: function () { doUndo(); } }
    });
  }

  /** 撤销一步，并把「撤销了什么」说出来 */
  function doUndo() {
    var label = store.undo();
    if (label) TL.ui.toast('已撤销「' + label + '」');
  }

  /** 重做一步，同样说明重做了什么 */
  function doRedo() {
    var label = store.redo();
    if (label) TL.ui.toast('已重做「' + label + '」');
  }

  /* ------------------------------------------------------------------ */
  /* 草稿：具体逻辑在 js/drafts.js，这里只做接线                           */
  /* ------------------------------------------------------------------ */

  /** 保存成功后：临时自动草稿删掉；已保存草稿保留并更新为「已存文件」 */
  function clearDraft() {
    return TL.drafts.afterFileSave();
  }

  /** 新建 / 打开项目前：放弃当前改动（临时自动草稿清掉，已保存草稿保留） */
  function abandonDrafts() {
    return TL.drafts.abandonCurrent();
  }

  /**
   * 启动时看看有没有上次没存盘的草稿。
   */
  function restoreDraft() {
    return TL.drafts.restoreOnStart();
  }

  var actions = TL.actions = {
    refresh: function () { render(); },

    /** 供面板等外部调用：撤销一步并给出提示 */
    undo: doUndo,
    redo: doRedo,

    newProject: function () {
      return confirmDiscard('新建项目').then(function (ok) {
        if (!ok) return null;
        // 用户已经明确放弃这些改动了：临时自动草稿清掉，已保存的草稿一律保留
        return abandonDrafts().then(function () {
          TL.fsio.reset();
          store.reset();
          TL.drafts.resetSession();
          TL.ui.toast('已新建空白项目');
          return null;
        });
      });
    },

    open: function () {
      return confirmDiscard('打开别的项目').then(function (ok) {
        if (!ok) return null;
        return TL.fsio.open(store).then(function (result) {
          // 文件真的打开之后才放弃旧会话的临时草稿：用户取消选文件时什么都不该丢
          return abandonDrafts().then(function () {
            TL.drafts.resetSession();
            if (result) actions.announceLoad(result);
            return null;
          });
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
          return abandonDrafts().then(function () {
            TL.drafts.resetSession();
            actions.announceLoad(result);
            return null;
          });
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

    /** 存成 zip 文件（写回原文件或下载）。草稿由 TL.drafts.afterFileSave() 配合处理。 */
    save: function () {
      return TL.fsio.save(store).then(function (result) {
        store.markSaved('file');
        return clearDraft().then(function () {
          actions.announceSave(result);
          return null;
        });
      }).catch(function (err) {
        if (!isAbort(err)) reportError('保存失败', err);
        return null;
      });
    },

    /** 主动把当前项目存为草稿：不打包、不下载，只写浏览器本地存储 */
    saveDraft: function () {
      return TL.drafts.saveManual().then(function () { return null; });
    },

    /** 打开草稿列表 */
    openDrafts: function () {
      return TL.drafts.openList();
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
          store.markSaved('file');
          return clearDraft().then(function () {
            actions.announceSave(result);
            return null;
          });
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

      // 一次删掉一大片时先问一句；小删除不打断，靠提示条上的「撤销」兜底
      if (count > TL.CONFIRM_DELETE_OVER) {
        return TL.ui.confirm('要删除 ' + count + ' 个节点吗？按 Ctrl+Z 可以撤销。', {
          title: '删除 ' + count + ' 个节点',
          okLabel: '删除',
          danger: true
        }).then(function (ok) {
          if (ok) performDelete(ids, count);
          return null;
        });
      }
      performDelete(ids, count);
      return null;
    },

    /**
     * 把选中的节点在同级列表里挪 delta 位（-1 上移，+1 下移）。
     * 多选时整批移动，整批保持相对顺序。
     * 到边界时不动，给一句提示，别让用户以为按键没反应。
     */
    moveSelected: function (delta) {
      var ids = selectionIds();
      if (!ids.length) return false;

      // 只取最外层：选中的节点里若有别人的祖先，跟着祖先一起走就行
      var tops = ids.filter(function (id) {
        return !ids.some(function (other) {
          return other !== id && store.isInside(id, other);
        });
      });
      var loc = store.locate(tops[0]);
      if (!loc) return false;

      // 整批在同一个容器里才能按「同级挪一位」处理
      var sameContainer = tops.every(function (id) {
        var l = store.locate(id);
        return l && l.list === loc.list;
      });
      if (!sameContainer) {
        TL.ui.toast('选中的节点不在同一个位置，没法整批上下移', 'warn');
        return false;
      }

      var from = Math.min.apply(null, tops.map(function (id) {
        return store.locate(id).index;
      }));
      var to = Math.max.apply(null, tops.map(function (id) {
        return store.locate(id).index;
      }));
      if (delta < 0 && from === 0) {
        TL.ui.toast('已经在最前面了');
        return false;
      }
      if (delta > 0 && to === loc.list.length - 1) {
        TL.ui.toast('已经在最后面了');
        return false;
      }

      var containerId = loc.parentId || loc.axisId;
      // 往前挪：插在「第一个被选中项的前一位」，即 from - 1。
      // 往后挪：目标是「最后一位的后一位」，但 moveNodes 会把插入点里
      // 位于它之前的被移动项减掉（见 store.moveNodes 的下标换算），
      // 所以这里要传 to + 2，减完正好落在 to + 1。
      var index = delta < 0 ? from - 1 : to + 2;
      var moved = store.moveNodes(tops, containerId, index);
      if (moved) {
        TL.bus.emit('focus-node', { nodeId: store.selection.nodeId });
      }
      return moved;
    },

    /**
     * 键盘导航：按页面显示顺序移动选中。
     * ↑ / ↓ 走前后一个，Home / End 到首尾。
     * 只动选中，不改数据，所以不进撤销栈。
     */
    navigate: function (key) {
      var order = store.pageOrder();
      if (!order.length) return false;
      var current = store.selection.nodeId;
      var at = order.indexOf(current);

      var next;
      if (key === 'Home') {
        next = order[0];
      } else if (key === 'End') {
        next = order[order.length - 1];
      } else if (at < 0) {
        // 还没选中任何节点：从第一个开始
        next = order[0];
      } else {
        var step = key === 'ArrowUp' ? -1 : 1;
        var to = at + step;
        if (to < 0 || to >= order.length) {
          TL.ui.toast(step < 0 ? '已经是第一个节点了' : '已经是最后一个节点了');
          return false;
        }
        next = order[to];
      }

      store.select(next);
      // 选中变了就把焦点交给那张卡片，后续按键才能继续走导航
      var card = canvas.querySelector('li.node[data-node-id="' + next + '"] .node-card');
      if (card) {
        card.focus({ preventScroll: true });
        if (card.scrollIntoView) card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      return true;
    },

    copy: function () {
      var ids = selectionIds();
      if (!ids.length) { TL.ui.toast('先选中要复制的节点'); return; }
      var tops = store.copyNodes(ids);
      // 同时把标记写进系统剪贴板：这样 Ctrl+C 之后 Ctrl+V 能认出「这是节点」，
      // 而不是把节点 ID 当成一段普通文字贴进正文
      TL.paste.writeNodes(tops);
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
  els.btnDrafts.addEventListener('click', actions.openDrafts);
  els.btnUndo.addEventListener('click', doUndo);
  els.btnRedo.addEventListener('click', doRedo);
  els.btnSearch.addEventListener('click', function () { TL.search.toggle(); });
  els.btnZoomIn.addEventListener('click', function () { TL.zoom.zoomIn(); });
  els.btnZoomOut.addEventListener('click', function () { TL.zoom.zoomOut(); });
  els.btnZoomReset.addEventListener('click', function () { TL.zoom.reset(); });
  els.btnZoomFit.addEventListener('click', function () { TL.zoom.fit(); });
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
  // 拖拽自动滚动时卡片在动，连接线要跟着重画
  TL.bus.on('scrolled', function () {
    if (links) links.schedule();
  });

  // 面板里的单行输入框按回车：提交并把焦点还给页面，方便接着按回车加下一个节点
  panel.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' || event.target.tagName !== 'INPUT') return;
    event.preventDefault();
    event.target.blur();
  });

  // 焦点进 / 出面板输入框时刷新「正在输入」提示
  panel.addEventListener('focusin', syncTypingHint);
  panel.addEventListener('focusout', function () {
    // 焦点在面板内部从一个输入框跳到另一个时不该闪一下，
    // 用 setTimeout 等焦点落定再看
    setTimeout(syncTypingHint, 0);
  });

  function inField(event) {
    var el = event.target;
    if (!el || !el.tagName) return false;
    return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ||
      el.tagName === 'SELECT' || el.isContentEditable;
  }

  /**
   * 焦点是否落在按钮或链接上。
   * 这类元素上 Enter / 空格是「激活它」、Tab 是「移开焦点」，
   * 都不能被当成对节点的操作，否则鼠标点完按钮再按回车就会凭空多出一个节点。
   * 只守 Enter / Tab / Delete 三个键，不放进 inField()——
   * 那是 Ctrl+Z 等快捷键的总闸，在那里排除按钮会连撤销都按不动。
   */
  function onControl(event) {
    var el = event.target;
    while (el && el !== document.body) {
      if (el.tagName === 'BUTTON' || el.tagName === 'A') return true;
      el = el.parentNode;
    }
    return false;
  }

  /** 这几个键用于在画布上移动选中 */
  function isCanvasNavKey(key) {
    return key === 'ArrowUp' || key === 'ArrowDown' || key === 'Home' || key === 'End';
  }

  /**
   * 方向键导航的生效范围：焦点在画布内，或者干脆在 body 上（没点过任何控件）。
   * 焦点在顶栏 / 面板 / 弹窗里时不该抢它们的方向键。
   */
  function canvasHasFocus() {
    var active = document.activeElement;
    if (!active || active === document.body) return true;
    return canvas.contains(active);
  }

  document.addEventListener('keydown', function (event) {
    // 弹窗、媒体预览、搜索面板打开时，快捷键归它们自己管
    if (TL.ui.openCount > 0 || TL.player.isOpen || TL.search.isOpen) return;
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
    if (mod && event.shiftKey && key === 'd') { event.preventDefault(); actions.openDrafts(); return; }
    if (mod && key === 'p') { event.preventDefault(); actions.openPrint(); return; }
    if (mod && key === 'n') { event.preventDefault(); actions.newProject(); return; }

    // Ctrl+K 打开搜索；Ctrl+F 被浏览器占着做原生查找，也拉过来——
    // 原生查找不会切页、不会展开祖先，搜到了也用不上
    if (mod && key === 'k') { event.preventDefault(); TL.search.toggle(); return; }
    if (mod && key === 'f') {
      event.preventDefault();
      TL.search.open();
      return;
    }

    // 缩放：接管浏览器的整页缩放，改成只缩放画布
    if (mod && (key === '=' || key === '+')) { event.preventDefault(); TL.zoom.zoomIn(); return; }
    if (mod && key === '-') { event.preventDefault(); TL.zoom.zoomOut(); return; }
    if (mod && key === '0') { event.preventDefault(); TL.zoom.reset(); return; }

    if (inField(event)) return;   // 输入框里交给浏览器自己处理

    if (mod && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) doRedo(); else doUndo();
      return;
    }
    if (mod && key === 'y') { event.preventDefault(); doRedo(); return; }

    if (mod && key === 'a') { event.preventDefault(); store.selectAll(); return; }
    if (mod && key === 'c') { event.preventDefault(); actions.copy(); return; }
    if (mod && key === 'x') { event.preventDefault(); actions.cut(); return; }
    if (mod && key === 'd') { event.preventDefault(); actions.duplicate(); return; }
    // Ctrl+V 不在这里处理：剪贴板内容（文字、图片）只有 paste 事件拿得到，
    // 而这里 preventDefault 会让浏览器根本不发 paste 事件。见 js/paste.js。

    var nodeId = store.selection.nodeId;
    if (event.key === 'Escape') {
      if (nodeId || store.selection.axisId) store.select(null);
      return;
    }

    // Alt+↑ / Alt+↓：在同级列表里挪一位。
    // Alt 在本项目里已经是修饰键（加号、滚轮），这里沿用同一套手感；
    // 浏览器的前进 / 后退是 Alt+←/→，不冲突。
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      if (nodeId && store.findNode(nodeId)) {
        actions.moveSelected(event.key === 'ArrowUp' ? -1 : 1);
      }
      return;
    }

    // ↑ / ↓ / Home / End：在画布上按显示顺序移动选中（键盘可达性）。
    // 只在焦点位于画布内或页面本身时接管，免得抢走输入框和按钮的方向键。
    if (!event.altKey && !mod && isCanvasNavKey(event.key) && canvasHasFocus()) {
      event.preventDefault();
      actions.navigate(event.key);
      return;
    }

    if (!nodeId || !store.findNode(nodeId)) return;

    // 焦点在按钮 / 链接上：这几个键归控件自己用
    if (onControl(event)) return;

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
    // 先把还没落盘的草稿补写出去：IndexedDB 的写入在页面卸载后仍会完成
    TL.drafts.flush();
    if (!store.isDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  });

  /* 切到后台 / 页面被隐藏时立刻落盘。
     这两个时机比 beforeunload 可靠：移动端和浏览器崩溃前往往只触发这里。 */
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') TL.drafts.flush();
  });
  window.addEventListener('pagehide', function () { TL.drafts.flush(); });

  // 浏览器菜单里的打印：保证打印区域里一定有内容。
  // 菜单打印不会触发页面里的快捷键分支，所以这里直接按当前范围生成。
  window.addEventListener('beforeprint', function () {
    if (!printPreview.hidden) return;
    TL.viewPrint.render(store, printRoot, printScope || { pageId: store.activePage().id });
  });

  /* ------------------------------------------------------------------ */

  TL.dnd.install(canvas, store);
  TL.paste.install(store);
  links = TL.connectors.install(canvas, store);
  // 缩放变化后要重画连接线：SVG 的坐标是未缩放单位，比例变了就得重新换算
  TL.zoom.install(canvas, {
    onChange: function () {
      syncZoomLabel();
      if (links) links.schedule();
    }
  });
  store.subscribe(function (info) {
    render(info);
    // 载入 / 新建 / 保存 / 删除当前草稿这几步自己管草稿，其余改动按需落盘
    if (info.origin === 'io') return;
    // 撤销回到「和文件一致」的状态时，草稿也没用了，取消待写的自动草稿
    if (!info.dirty) { TL.drafts.settled(); return; }
    // 只是选中、切视图、折叠展开，不算内容改动：不触发自动写。
    // 尤其删掉当前草稿后，点一下画布不该马上又生成一份草稿。
    if (info.origin === 'select' || info.transient) return;
    TL.drafts.schedule();
  });
  render();

  // 自动草稿的接线在文件末尾（依赖 TL.drafts）
  TL.drafts.init(store);
  // 启动时先看有没有上次没存盘的草稿；读不到就当作没有，不影响正常使用
  restoreDraft();
})(window);
