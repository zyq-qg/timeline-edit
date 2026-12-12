/* 素材：导入、两种存法、会话内 ObjectURL 缓存。
 *
 * 浏览器在 file:// 下拿不到任意本地文件，所以每个素材都必须在会话内
 * 由用户手势（文件选择器 / 拖入窗口）取得。两种存法的区别只在于
 * 保存时：embed 的字节写进项目包，path 的只记路径。
 * 会话结束后 path 素材需要重新关联，embed 素材从包里读回。
 *
 * 这里的字节按素材 ID 缓存，不进撤销快照（快照只含 JSON 数据）。
 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var MAX_EMBED_BYTES = TL.MAX_EMBED_BYTES;

  /** 内存里保管的二进制：assetId -> {bytes, type, size} */
  var blobs = {};
  /** 按素材 ID 缓存的 ObjectURL，重绘时不重复创建 */
  var urls = {};

  function release(assetId) {
    if (urls[assetId]) {
      URL.revokeObjectURL(urls[assetId]);
      delete urls[assetId];
    }
  }

  function remember(assetId, bytes, type) {
    release(assetId);
    blobs[assetId] = { bytes: bytes, type: type, size: bytes.length };
  }

  /** 把字节挂到一个素材 ID 上（导入时先用它缓存，再由 store 提交引用） */
  function adopt(assetId, bytes, type) {
    remember(assetId, bytes, type || 'application/octet-stream');
  }

  function has(assetId) {
    return !!blobs[assetId];
  }

  function bytesOf(assetId) {
    return blobs[assetId] ? blobs[assetId].bytes : null;
  }

  function sizeOf(assetId) {
    return blobs[assetId] ? blobs[assetId].size : 0;
  }

  function drop(assetId) {
    release(assetId);
    delete blobs[assetId];
  }

  function clear() {
    Object.keys(urls).forEach(release);
    blobs = {};
  }

  /** 素材在会话内的显示地址；没有字节时返回 null */
  function urlOf(assetId) {
    if (urls[assetId]) return urls[assetId];
    if (!blobs[assetId]) return null;
    urls[assetId] = URL.createObjectURL(
      new Blob([blobs[assetId].bytes], { type: blobs[assetId].type }));
    return urls[assetId];
  }

  /** 项目里登记了、但当前会话没有字节的素材（path 素材的常态） */
  function missing(project) {
    return Object.keys(project.assets).filter(function (id) {
      return !blobs[id];
    });
  }

  /** 从已载入的项目包里恢复嵌入素材的字节，返回恢复的个数 */
  function restoreEmbedded(project, entries) {
    var byName = {};
    entries.forEach(function (entry) { byName[entry.name] = entry.bytes; });
    var restored = 0;
    Object.keys(project.assets).forEach(function (id) {
      var asset = project.assets[id];
      if (asset.mode !== 'embed' || !asset.file) return;
      var data = byName[asset.file];
      if (data) {
        remember(id, data, asset.mime);
        restored++;
      }
    });
    return restored;
  }

  /** 从磁盘读入一个文件，返回 {name, type, path, size, bytes} */
  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () {
        reject(new Error('读取文件「' + file.name + '」失败'));
      };
      reader.onload = function () {
        resolve({
          name: file.name,
          type: file.type || TL.guessMime(file.name),
          path: file.path || '',
          size: file.size,
          bytes: new Uint8Array(reader.result)
        });
      };
      reader.readAsArrayBuffer(file);
    });
  }

  function isImage(file) {
    return TL.mediaKindOfFile(file) === 'image';
  }

  /** 能放进节点的媒体：图片、视频、音频 */
  function isMedia(file) {
    return TL.mediaKindOfFile(file) !== 'other';
  }

  /** 弹出文件选择器，返回选中的文件列表 */
  function pickFiles(options) {
    var opts = options || {};
    return new Promise(function (resolve) {
      var input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      if (opts.anyType) input.accept = '';
      else input.accept = opts.accept || 'image/*,video/*,audio/*';
      input.style.display = 'none';
      document.body.appendChild(input);

      var finished = false;
      function finish(files) {
        if (finished) return;
        finished = true;
        window.removeEventListener('focus', onFocus);
        if (input.parentNode) input.parentNode.removeChild(input);
        resolve(files);
      }
      // 用户取消时 change 不会触发，靠窗口重新获得焦点兜底
      function onFocus() {
        setTimeout(function () { finish([]); }, 300);
      }
      input.addEventListener('change', function () {
        finish(Array.prototype.slice.call(input.files || []));
      });
      window.addEventListener('focus', onFocus);
      input.click();
    });
  }

  /** 嵌入素材的总字节数 */
  function embeddedSize(project) {
    return Object.keys(project.assets).reduce(function (sum, id) {
      return project.assets[id].mode === 'embed' ? sum + sizeOf(id) : sum;
    }, 0);
  }

  TL.assets = {
    adopt: adopt,
    readFile: readFile,
    isImage: isImage,
    isMedia: isMedia,
    pickFiles: pickFiles,
    urlOf: urlOf,
    has: has,
    bytesOf: bytesOf,
    sizeOf: sizeOf,
    drop: drop,
    clear: clear,
    missing: missing,
    restoreEmbedded: restoreEmbedded,
    embeddedSize: embeddedSize,
    MAX_EMBED_BYTES: MAX_EMBED_BYTES
  };
})(typeof window !== 'undefined' ? window : globalThis);
