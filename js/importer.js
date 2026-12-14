/* 导入图片与重新关联素材。
 * 导入每个文件时让用户选「嵌入项目」还是「只存路径」；
 * 也可以把图片文件直接拖到某个节点上。 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  /** 返回 Promise<'embed' | 'path' | null>。必须选一种才能点「导入」。 */
  function askMode(files) {
    var total = files.reduce(function (sum, f) { return sum + (f.size || 0); }, 0);
    var picked = null;

    function choice(mode) {
      return TL.h('button', {
        class: 'choice',
        type: 'button',
        onclick: function (event) {
          picked = mode;
          var buttons = event.currentTarget.parentNode.querySelectorAll('.choice');
          Array.prototype.forEach.call(buttons, function (b) { b.classList.remove('is-picked'); });
          event.currentTarget.classList.add('is-picked');
          if (confirmButton) confirmButton.disabled = false;
        }
      }, [
        TL.h('span', { class: 'choice-title' }, mode === 'embed' ? '嵌入项目' : '只存路径'),
        TL.h('span', { class: 'choice-desc' }, mode === 'embed'
          ? '内容写进项目包。换电脑、移动文件夹都不会丢图，代价是项目文件变大。'
          : '项目里只记文件位置。项目文件很小，但素材被移动或换电脑后需要重新关联。')
      ]);
    }

    var confirmButton = null;
    return TL.ui.dialog({
      title: files.length > 1 ? '导入 ' + files.length + ' 个文件' : '导入「' + files[0].name + '」',
      content: [
        TL.h('p', { class: 'dialog-text' },
          (files.length > 1 ? '共 ' : '大小 ') + TL.formatSize(total) + '。选择这些素材的保存方式：'),
        TL.h('div', { class: 'choice-list' }, [choice('embed'), choice('path')])
      ],
      actions: [
        { label: '取消', value: null },
        { label: '导入', value: 'go', primary: true }
      ],
      dismissValue: null,
      onOpen: function (box) {
        confirmButton = box.querySelector('.btn-primary');
        if (confirmButton) confirmButton.disabled = true;
        var first = box.querySelector('.choice');
        if (first) first.focus();
      }
    }).then(function (result) {
      return result === 'go' ? picked : null;
    });
  }

  /** 把已读入的文件登记为素材并挂到节点上 */
  function attach(store, nodeId, loaded, mode) {
    var node = store.findNode(nodeId);
    if (!node) return { added: 0, oversized: 0 };

    var added = 0;
    var oversized = 0;
    loaded.forEach(function (item) {
      var id = TL.uid('as');
      TL.assets.adopt(id, item.bytes, item.type);      // 先缓存字节，再提交引用
      var result = store.addAsset({
        id: id,
        name: item.name,
        mime: item.type,
        mode: mode,
        path: item.path,
        size: item.size
      }, nodeId);
      if (result.overSize && mode === 'embed') oversized++;
      added++;
    });
    return { added: added, oversized: oversized };
  }

  function report(result) {
    if (!result.added) return;
    var message = '已导入 ' + result.added + ' 个媒体文件';
    if (result.oversized) {
      message += '；其中 ' + result.oversized + ' 个超过 ' +
        TL.formatSize(TL.MAX_EMBED_BYTES) + '，项目文件会很大';
    }
    TL.ui.toast(message, result.oversized ? 'warn' : '');
  }

  function loadAll(files) {
    return Promise.all(files.map(function (file) {
      return TL.assets.readFile(file).catch(function () { return null; });
    })).then(function (loaded) {
      var ok = loaded.filter(Boolean);
      if (!ok.length && files.length) TL.ui.toast('没有文件读取成功', 'error');
      return ok;
    });
  }

  /** 导入媒体（图片 / 视频 / 音频）到指定节点 */
  function importMedia(store, nodeId, accept) {
    if (!store.findNode(nodeId)) return Promise.resolve();
    return TL.assets.pickFiles({ accept: accept }).then(function (files) {
      files = files.filter(TL.assets.isMedia);
      if (!files.length) return null;
      return askMode(files).then(function (mode) {
        if (!mode) return null;
        return loadAll(files).then(function (loaded) {
          report(attach(store, nodeId, loaded, mode));
          return null;
        });
      });
    });
  }

  /** 窗口上拖入文件：媒体挂到目标节点，.zip 当作项目打开 */
  function handleDrop(store, event, targetNodeId) {
    var files = Array.prototype.slice.call(event.dataTransfer.files || []);
    if (!files.length) return Promise.resolve();

    var zip = files.find(function (f) { return /\.zip$/i.test(f.name); });
    if (zip && files.length === 1) {
      return TL.actions.openFile(zip);
    }

    var media = files.filter(TL.assets.isMedia);
    if (!media.length) {
      TL.ui.toast('只支持图片、视频、音频；拖入 .zip 可以打开项目', 'warn');
      return Promise.resolve();
    }

    var nodeId = targetNodeId || store.selection.nodeId;
    if (!nodeId || !store.findNode(nodeId)) {
      TL.ui.toast('请先把文件拖到某个节点上，或先选中一个节点', 'warn');
      return Promise.resolve();
    }
    store.select(nodeId);   // 让右侧面板跟着显示这个节点

    return askMode(media).then(function (mode) {
      if (!mode) return null;
      return loadAll(media).then(function (loaded) {
        report(attach(store, nodeId, loaded, mode));
        return null;
      });
    });
  }

  /** 重新关联缺失的素材（按文件名或完整路径匹配） */
  function relink(store) {
    var pending = TL.assets.missing(store.project);
    if (!pending.length) {
      TL.ui.toast('没有需要关联的素材');
      return Promise.resolve();
    }
    return TL.assets.pickFiles({ anyType: true }).then(function (files) {
      if (!files.length) return null;
      return TL.fsio.relink(store, files).then(function (result) {
        if (result.matched) {
          TL.ui.toast('已关联 ' + result.matched + ' 个素材' +
            (result.stillMissing ? '，还有 ' + result.stillMissing + ' 个没找到' : ''));
        } else {
          TL.ui.toast('没有匹配上任何缺失的素材（按文件名或原路径匹配）', 'warn');
        }
        TL.actions.refresh();
        return null;
      });
    });
  }

  TL.importer = {
    importMedia: function (nodeId, accept) { return importMedia(TL.store, nodeId, accept); },
    relink: function () { return relink(TL.store); },
    handleDrop: function (event, nodeId) { return handleDrop(TL.store, event, nodeId); },
    /**
     * 从剪贴板拿到的文件：与拖入文件同一条路，
     * 也要问一次「嵌入项目 / 只存路径」。返回 Promise<{added, oversized}>。
     */
    pasteFiles: function (nodeId, files) {
      var store = TL.store;
      if (!store.findNode(nodeId)) return Promise.resolve({ added: 0, oversized: 0 });
      var media = files.filter(TL.assets.isMedia);
      if (!media.length) return Promise.resolve({ added: 0, oversized: 0 });
      return askMode(media).then(function (mode) {
        if (!mode) return { added: 0, oversized: 0 };
        return loadAll(media).then(function (loaded) {
          return attach(store, nodeId, loaded, mode);
        });
      });
    }
  };
})(window);
