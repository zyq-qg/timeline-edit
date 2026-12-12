/* 导出 PNG：把排版好的内容画成一张图片。
 *
 * 做法：把导出内容克隆一份，把每个元素的「计算后样式」写成内联 style，
 * 图片换成 data URL，再用 SVG 的 foreignObject 包起来画到 canvas 上。
 *
 * 为什么不用 CSS 样式表：file:// 下浏览器不允许读样式表文本
 * （访问 cssRules 会抛 SecurityError），所以只能逐元素内联。
 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  // 需要内联的属性。只列排版和外观用得到的，全部内联会让体积大到无法接受。
  var PROPS = [
    'display', 'position', 'top', 'right', 'bottom', 'left', 'z-index', 'float', 'clear',
    'box-sizing', 'width', 'min-width', 'max-width', 'height', 'min-height', 'max-height',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis',
    'justify-content', 'align-items', 'align-self', 'gap', 'row-gap', 'column-gap',
    'grid-template-columns', 'grid-column',
    'overflow', 'overflow-x', 'overflow-y', 'visibility', 'opacity',
    'background-color', 'background-image', 'background-size', 'background-position',
    'background-repeat', 'background-clip',
    'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
    'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
    'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
    'border-top-left-radius', 'border-top-right-radius',
    'border-bottom-right-radius', 'border-bottom-left-radius',
    'box-shadow', 'outline',
    'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height',
    'letter-spacing', 'text-align', 'text-decoration', 'text-transform', 'text-indent',
    'white-space', 'word-break', 'overflow-wrap', 'word-wrap', 'vertical-align',
    'list-style-type', 'list-style-position', 'object-fit', 'object-position',
    'transform', 'transform-origin', 'cursor', 'pointer-events'
  ];

  var MAX_SIDE = 16000;        // canvas 边长上限
  var MAX_PIXELS = 60e6;       // canvas 总像素上限，超了就降低倍率

  function dataUrlOf(bytes, mime) {
    var binary = '';
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return 'data:' + (mime || 'application/octet-stream') + ';base64,' + btoa(binary);
  }

  /** 把原元素树的计算样式写进克隆出来的副本 */
  function inlineStyles(original, clone, store) {
    var queue = [[original, clone]];
    while (queue.length) {
      var pair = queue.shift();
      var src = pair[0];
      var dst = pair[1];
      var computed = window.getComputedStyle(src);
      var css = '';
      PROPS.forEach(function (prop) {
        var value = computed.getPropertyValue(prop);
        if (value) css += prop + ':' + value + ';';
      });
      dst.setAttribute('style', css);

      if (src.tagName === 'IMG') {
        // blob URL 在 SVG 里取不到，换成 data URL
        var assetId = src.dataset.assetId;
        var bytes = assetId && TL.assets.bytesOf(assetId);
        if (bytes) {
          dst.setAttribute('src', dataUrlOf(bytes, TL.store.project.assets[assetId].mime));
        } else {
          dst.removeAttribute('src');
        }
      }

      var srcChildren = src.children;
      var dstChildren = dst.children;
      for (var i = 0; i < srcChildren.length && i < dstChildren.length; i++) {
        queue.push([srcChildren[i], dstChildren[i]]);
      }
    }
    void store;
  }

  /** 等所有图片解码完成，否则画出来是空的 */
  function waitForImages(root) {
    var images = Array.prototype.slice.call(root.querySelectorAll('img'));
    return Promise.all(images.map(function (img) {
      if (img.complete) return Promise.resolve();
      return new Promise(function (resolve) {
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', resolve, { once: true });
      });
    }));
  }

  /**
   * 把一个已经排好版的元素导出成 PNG。
   * 返回 Promise<{blob, width, height, scale}>。
   */
  function renderToPng(source, options) {
    var opts = options || {};
    var scale = opts.scale || 2;

    return waitForImages(source).then(function () {
      var rect = source.getBoundingClientRect();
      var width = Math.ceil(rect.width);
      var height = Math.ceil(rect.height);
      if (width < 1 || height < 1) throw new Error('没有可导出的内容');

      // 超出 canvas 上限时降低倍率
      var limit = Math.min(MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_PIXELS / (width * height)));
      if (limit < scale) scale = Math.max(0.5, Math.floor(limit * 100) / 100);

      var clone = source.cloneNode(true);
      inlineStyles(source, clone);

      // 克隆出来的节点没有样式表，根节点补上盒模型
      var host = document.createElement('div');
      host.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
      host.appendChild(clone);

      var xml = new XMLSerializer().serializeToString(host);
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height +
        '" viewBox="0 0 ' + width + ' ' + height + '">' +
        '<foreignObject x="0" y="0" width="' + width + '" height="' + height + '">' +
        xml + '</foreignObject></svg>';

      return new Promise(function (resolve, reject) {
        var image = new Image();
        image.onload = function () {
          var canvas = document.createElement('canvas');
          canvas.width = Math.round(width * scale);
          canvas.height = Math.round(height * scale);
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.setTransform(scale, 0, 0, scale, 0, 0);
          ctx.drawImage(image, 0, 0, width, height);
          canvas.toBlob(function (blob) {
            if (!blob) { reject(new Error('生成图片失败')); return; }
            resolve({ blob: blob, width: canvas.width, height: canvas.height, scale: scale });
          }, 'image/png');
        };
        image.onerror = function () { reject(new Error('把内容画成图片时失败')); };
        image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      });
    });
  }

  /** 触发浏览器下载 */
  function download(blob, name) {
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  TL.png = { renderToPng: renderToPng, download: download, dataUrlOf: dataUrlOf };
})(window);
