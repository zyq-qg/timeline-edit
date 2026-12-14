/* 项目的打开、保存与另存为。
 *
 * 首选 File System Access API（有文件句柄，可以直接写回原文件）；
 * 不支持时自动降级为「每次保存都下载一份」。
 * 窗口上拖入 .zip 也能打开项目。
 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var PICKER_TYPES = [{
    description: '时间轴项目（.zip）',
    accept: { 'application/zip': ['.zip'] }
  }];

  var fileHandle = null;   // 当前项目对应的文件句柄（仅本次会话有效）
  var fileName = '';       // 用于降级下载时的文件名

  function supportsHandles() {
    return typeof global.showOpenFilePicker === 'function' &&
      typeof global.showSaveFilePicker === 'function';
  }

  function suggestedName(store) {
    return TL.safeFileName(store.project.meta.title) + '.zip';
  }

  /* ------------------------------------------------------------------ */
  /* 打包                                                                */
  /* ------------------------------------------------------------------ */

  /** 生成项目包字节。返回 {bytes, skipped}，skipped 是会话里没有字节的嵌入素材数。 */
  function pack(store) {
    var text = store.serialize();           // 默认丢弃无人引用的素材
    var data = JSON.parse(text);
    var files = [{ name: 'project.json', bytes: text }];
    var skipped = 0;

    Object.keys(data.assets).forEach(function (id) {
      var asset = data.assets[id];
      if (asset.mode !== 'embed') return;
      var bytes = TL.assets.bytesOf(id);
      if (!bytes) { skipped++; return; }
      // 兜底：条目名不能为空，否则图片会写进一个无名条目，下次打开找不回来。
      var name = asset.file || ('assets/' + id + '.' + (TL.ext(asset.name) || 'bin'));
      files.push({ name: name, bytes: bytes });
    });

    return { bytes: TL.zip.write(files), skipped: skipped };
  }

  /* ------------------------------------------------------------------ */
  /* 读包                                                                */
  /* ------------------------------------------------------------------ */

  /**
   * 从项目包字节载入项目。
   * 返回 {warnings, restored, missing}；失败时抛出带中文说明的 Error。
   */
  function loadFromBytes(store, input, name) {
    return TL.zip.read(input).then(function (entries) {
      var main = null;
      entries.forEach(function (entry) {
        if (entry.name === 'project.json' || /(^|\/)project\.json$/.test(entry.name)) {
          main = entry;
        }
      });
      if (!main) throw new Error('这个 zip 里没有 project.json，不是时间轴项目');

      var raw;
      try {
        raw = JSON.parse(new TextDecoder('utf-8').decode(main.bytes));
      } catch (err) {
        throw new Error('project.json 已损坏，无法解析');
      }

      // 先校验结构：通过之前不碰当前会话的任何状态，
      // 这样打开一个坏文件不会把正在编辑的项目搞成图片全丢。
      var checked = TL.normalizeProject(raw);   // 结构不对会在这里抛出

      // 记下本次会话里已经读到过字节的素材：重新打开同一个项目时，
      // 「只存路径」的素材不用再让用户关联一次。
      var previous = {};
      Object.keys(store.project.assets).forEach(function (id) {
        var bytes = TL.assets.bytesOf(id);
        if (bytes) previous[id] = { name: store.project.assets[id].name, bytes: bytes };
      });

      TL.assets.clear();
      // 字节必须在 store.load 之前全部就位：load 会立刻触发重绘，
      // 晚到的字节会让图片停在「缺失」状态直到下一次重绘。
      var restored = TL.assets.restoreEmbedded(checked.project, entries);
      Object.keys(checked.project.assets).forEach(function (id) {
        var asset = checked.project.assets[id];
        var old = previous[id];
        if (asset.mode !== 'path' || TL.assets.has(id) || !old || old.name !== asset.name) return;
        TL.assets.adopt(id, old.bytes, asset.mime);
      });

      var warnings = store.load(raw);

      var lost = TL.assets.missing(store.project).filter(function (id) {
        return store.project.assets[id].mode === 'embed';
      });
      if (lost.length) {
        warnings.push('有 ' + lost.length + ' 个嵌入素材在包里找不到，可能已损坏');
      }

      fileHandle = null;
      fileName = name || 'project.zip';
      return {
        warnings: warnings,
        restored: restored,
        missing: TL.assets.missing(store.project).length
      };
    });
  }

  /* ------------------------------------------------------------------ */
  /* 打开                                                                */
  /* ------------------------------------------------------------------ */

  function open(store) {
    if (supportsHandles()) {
      return global.showOpenFilePicker({ types: PICKER_TYPES, multiple: false })
        .then(function (handles) {
          var handle = handles[0];
          return handle.getFile().then(function (file) {
            return file.arrayBuffer().then(function (buf) {
              return loadFromBytes(store, new Uint8Array(buf), file.name)
                .then(function (result) {
                  fileHandle = handle;
                  result.name = file.name;
                  return result;
                });
            });
          });
        });
    }

    return new Promise(function (resolve, reject) {
      var input = document.createElement('input');
      input.type = 'file';
      input.accept = '.zip,application/zip';
      input.style.display = 'none';
      document.body.appendChild(input);
      input.addEventListener('change', function () {
        var file = input.files && input.files[0];
        document.body.removeChild(input);
        if (!file) { resolve(null); return; }
        file.arrayBuffer().then(function (buf) {
          return loadFromBytes(store, new Uint8Array(buf), file.name);
        }).then(function (result) {
          result.name = file.name;
          resolve(result);
        }).catch(reject);
      });
      input.click();
    });
  }

  /** 拖入窗口的 .zip 文件 */
  function openFile(store, file) {
    return file.arrayBuffer().then(function (buf) {
      return loadFromBytes(store, new Uint8Array(buf), file.name);
    }).then(function (result) {
      result.name = file.name;
      return result;
    });
  }

  /* ------------------------------------------------------------------ */
  /* 保存                                                                */
  /* ------------------------------------------------------------------ */

  function download(bytes, name) {
    var blob = new Blob([bytes], { type: 'application/zip' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  /** 把字节写到当前文件（有句柄）或下载一份。返回 {mode, name, skipped} */
  function writeBytes(store, bytes, skipped, handle, name) {
    if (handle) {
      return handle.createWritable().then(function (writable) {
        return writable.write(bytes).then(function () {
          return writable.close();
        });
      }).then(function () {
        fileHandle = handle;
        fileName = name || fileName;
        return { mode: 'handle', name: fileName, skipped: skipped };
      });
    }
    var target = name || fileName || suggestedName(store);
    download(bytes, target);
    fileName = target;
    return Promise.resolve({ mode: 'download', name: target, skipped: skipped });
  }

  /** 保存：写回原文件；没有句柄时先让用户选位置 */
  function save(store) {
    var packed = pack(store);
    if (fileHandle) {
      return writeBytes(store, packed.bytes, packed.skipped, fileHandle, fileName);
    }
    return saveAs(store, packed);
  }

  /** 另存为：总是让用户选位置 */
  function saveAs(store, prepacked) {
    var packed = prepacked || pack(store);
    if (supportsHandles()) {
      return global.showSaveFilePicker({
        suggestedName: suggestedName(store),
        types: PICKER_TYPES
      }).then(function (handle) {
        return writeBytes(store, packed.bytes, packed.skipped, handle, handle.name);
      });
    }
    return writeBytes(store, packed.bytes, packed.skipped, null, suggestedName(store));
  }

  /* ------------------------------------------------------------------ */
  /* 重新关联「只存路径」的素材                                          */
  /* ------------------------------------------------------------------ */

  /**
   * 用户重新选中素材文件后，按文件名或完整路径对回缺失的素材。
   * 返回 {matched, stillMissing}。
   */
  function relink(store, files) {
    var project = store.project;
    var pending = TL.assets.missing(store.project);
    if (!pending.length) return Promise.resolve({ matched: 0, stillMissing: 0 });

    return Promise.all(files.map(function (file) {
      return TL.assets.readFile(file).catch(function () { return null; });
    })).then(function (loaded) {
      var matched = 0;
      loaded.forEach(function (item) {
        if (!item) return;
        var id = pending.find(function (pid) {
          var asset = project.assets[pid];
          if (TL.assets.has(pid)) return false;
          if (item.path && asset.path && item.path === asset.path) return true;
          return item.name === asset.name;
        });
        if (!id) return;
        TL.assets.adopt(id, item.bytes, project.assets[id].mime);
        matched++;
      });
      return { matched: matched, stillMissing: TL.assets.missing(project).length };
    });
  }

  /** 新建项目：清空句柄与素材 */
  function reset() {
    fileHandle = null;
    fileName = '';
    TL.assets.clear();
  }

  /**
   * 只记下文件名，不认领文件句柄。
   * 从草稿恢复时用：知道这份内容原本叫什么，但句柄已经随上次会话失效了，
   * 所以保存时会走「另存为」而不是偷偷写回一个不存在的句柄。
   */
  function adoptFileName(name) {
    fileHandle = null;
    fileName = name || '';
  }

  TL.fsio = {
    open: open,
    openFile: openFile,
    loadFromBytes: loadFromBytes,
    save: save,
    saveAs: saveAs,
    pack: pack,
    relink: relink,
    reset: reset,
    adoptFileName: adoptFileName,
    supportsHandles: supportsHandles,
    get fileName() { return fileName; },
    get hasHandle() { return !!fileHandle; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
