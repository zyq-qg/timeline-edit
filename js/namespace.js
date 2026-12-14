/* 全局命名空间与通用工具函数。
 * 约定：所有模块都挂在 window.TL 上，按 index.html 中的顺序依次加载，
 * 不使用 ES 模块（file:// 下 Chrome 不允许加载模块脚本）。 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  TL.FORMAT = 'timeline-edit';
  /** 第 3 版：页面增加 unfiled（未归类节点），旧文件读入时补空数组 */
  TL.VERSION = 3;
  TL.UNDO_LIMIT = 100;
  /** 连续输入合并成一步撤销的静默期（毫秒） */
  TL.COALESCE_MS = 500;
  /** 单个嵌入素材的体积提示线（字节） */
  TL.MAX_EMBED_BYTES = 200 * 1024 * 1024;

  /** 删除超过这么多个节点时先弹确认框；小删除只给可撤销的提示 */
  TL.CONFIRM_DELETE_OVER = 5;
  /** 自动草稿的防抖时间（毫秒）：改动停下这么久才写盘 */
  TL.DRAFT_DEBOUNCE_MS = 1000;
  /** 带「撤销」按钮的提示停留多久（毫秒），要够长才点得到 */
  TL.UNDO_TOAST_MS = 6000;

  /**
   * 分支配色：时间轴上每个顶层节点（分支）各取一种颜色，
   * 它的子孙用同色系的浅色。取值来自参考的树形图示。
   * 没有显式标记色的节点按顶层顺序循环取色。
   */
  TL.BRANCH_COLORS = [
    '#e8837e', // 珊瑚红
    '#f0a86a', // 杏橙
    '#f1cf7a', // 鹅黄
    '#8fc7a4', // 薄荷绿
    '#7fb4d6', // 天蓝
    '#b49bd4', // 淡紫
    '#e59bb8', // 粉
    '#9fc3c0'  // 青灰
  ];

  /** 第 index 个分支的颜色 */
  TL.branchColor = function (index) {
    return TL.BRANCH_COLORS[((index % TL.BRANCH_COLORS.length) + TL.BRANCH_COLORS.length) %
      TL.BRANCH_COLORS.length];
  };

  /** 把颜色按 amount（0~1）向白色混合，得到同色系的浅色 */
  TL.tint = function (hex, amount) {
    return mixColor(hex, 255, amount);
  };

  /** 把颜色按 amount（0~1）向黑色混合，得到同色系的深色（用于文字） */
  TL.shade = function (hex, amount) {
    return mixColor(hex, 0, amount);
  };

  function mixColor(hex, target, amount) {
    var m = /^#([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return hex;
    var n = parseInt(m[1], 16);
    var mix = function (c) { return Math.round(c + (target - c) * amount); };
    var parts = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (c) {
      return ('0' + mix(c).toString(16)).slice(-2);
    });
    return '#' + parts.join('');
  }

  /** 节点上可用的标记色（留空表示跟随分支自动配色） */
  TL.COLOR_CHOICES = [''].concat(TL.BRANCH_COLORS);

  /** 可选的连接线样式；id 存进项目设置，label 给用户看 */
  TL.CONNECTOR_STYLES = [
    { id: 'curve', label: '曲线' },
    { id: 'rounded', label: '圆角折线' },
    { id: 'orthogonal', label: '直角折线' },
    { id: 'straight', label: '斜线' }
  ];

  TL.DEFAULT_CONNECTOR = 'curve';

  /** 把任意输入收敛成合法的连接线样式 id */
  TL.connectorStyle = function (value) {
    var found = TL.CONNECTOR_STYLES.some(function (s) { return s.id === value; });
    return found ? value : TL.DEFAULT_CONNECTOR;
  };

  /** 生成项目内唯一的 ID */
  TL.uid = function (prefix) {
    return (prefix || 'id') + '_' +
      Date.now().toString(36) + '_' +
      Math.random().toString(36).slice(2, 8);
  };

  /** 创建元素：h('div', {class:'x', onclick:fn}, [children]) */
  TL.h = function (tag, attrs, children) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var val = attrs[key];
        if (val === null || val === undefined) return;
        if (val === false) {
          // draggable=false 必须写成属性，跳过就等于没禁用拖拽
          if (key === 'draggable') el.setAttribute('draggable', 'false');
          return;
        }
        if (key === 'class') {
          el.className = val;
        } else if (key === 'dataset') {
          Object.keys(val).forEach(function (d) { el.dataset[d] = val[d]; });
        } else if (key === 'style' && typeof val === 'object') {
          Object.keys(val).forEach(function (s) {
            if (s.indexOf('--') === 0) el.style.setProperty(s, val[s]);
            else el.style[s] = val[s];
          });
        } else if (key.indexOf('on') === 0 && typeof val === 'function') {
          el.addEventListener(key.slice(2), val);
        } else if (key in el && key !== 'list') {
          el[key] = val;
        } else {
          el.setAttribute(key, val === true ? '' : val);
        }
      });
    }
    TL.append(el, children);
    return el;
  };

  TL.append = function (el, children) {
    if (children === null || children === undefined || children === false) return el;
    if (Array.isArray(children)) {
      children.forEach(function (c) { TL.append(el, c); });
      return el;
    }
    if (children instanceof Node) {
      el.appendChild(children);
    } else {
      el.appendChild(document.createTextNode(String(children)));
    }
    return el;
  };

  TL.clear = function (el) {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
  };

  /** 深拷贝纯 JSON 数据 */
  TL.clone = function (obj) {
    return JSON.parse(JSON.stringify(obj));
  };

  /** 人类可读的文件体积 */
  TL.formatSize = function (bytes) {
    if (!bytes || bytes < 1024) return (bytes || 0) + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  };

  /**
   * 时间戳给人看的写法。
   * withDate 为假时只给「10:24」，为真时给「12-13 20:15」。
   * 传入的是 ISO 字符串、毫秒数或 Date，解析不出来时返回空串。
   */
  TL.formatTime = function (value, withDate) {
    if (value === null || value === undefined || value === '') return '';
    var date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return '';
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var clock = pad(date.getHours()) + ':' + pad(date.getMinutes());
    if (!withDate) return clock;
    return (date.getMonth() + 1) + '-' + date.getDate() + ' ' + clock;
  };

  /** 取文件扩展名（小写，不含点） */
  TL.ext = function (name) {
    var m = /\.([^.]+)$/.exec(name || '');
    return m ? m[1].toLowerCase() : '';
  };

  /**
   * 中文数字：1 → 一，12 → 十二，25 → 二十五。
   * 用于「页面二」这类默认名字，与「页面一」保持同一种写法。
   * 超出 99 时直接回退成阿拉伯数字，不做更复杂的读法。
   */
  TL.cnNum = function (n) {
    var digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
    var num = Math.floor(Number(n));
    if (!isFinite(num) || num < 0) return String(n);
    if (num < 10) return digits[num];
    if (num < 100) {
      var tens = Math.floor(num / 10);
      var ones = num % 10;
      // 10~19 读作「十几」，不写「一十」
      var head = tens === 1 ? '十' : digits[tens] + '十';
      return head + (ones ? digits[ones] : '');
    }
    return String(num);
  };

  /** 根据扩展名推断 MIME */
  TL.guessMime = function (name, fallback) {
    var map = {
      jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
      webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', avif: 'image/avif',
      mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/x-m4v',
      ogv: 'video/ogg', mkv: 'video/x-matroska',
      mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
      aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/opus'
    };
    return map[TL.ext(name)] || fallback || 'application/octet-stream';
  };

  TL.isImageMime = function (mime) {
    return /^image\//.test(mime || '');
  };

  TL.isVideoMime = function (mime) {
    return /^video\//.test(mime || '');
  };

  TL.isAudioMime = function (mime) {
    return /^audio\//.test(mime || '');
  };

  /** 素材属于哪一类：image / video / audio / other */
  TL.mediaKind = function (mime) {
    if (TL.isImageMime(mime)) return 'image';
    if (TL.isVideoMime(mime)) return 'video';
    if (TL.isAudioMime(mime)) return 'audio';
    return 'other';
  };

  /** 按文件判断它是哪一类媒体（先用 MIME，浏览器不认时退回扩展名） */
  TL.mediaKindOfFile = function (file) {
    var byMime = TL.mediaKind(file.type);
    if (byMime !== 'other') return byMime;
    return TL.mediaKind(TL.guessMime(file.name));
  };

  /** 去掉文件名里不能用的字符 */
  TL.safeFileName = function (name) {
    return String(name || '未命名')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 80) || '未命名';
  };

  /** 简易事件总线：TL.bus.on('change', fn) */
  TL.bus = (function () {
    var map = {};
    return {
      on: function (name, fn) {
        (map[name] = map[name] || []).push(fn);
      },
      emit: function (name, payload) {
        (map[name] || []).forEach(function (fn) {
          try { fn(payload); } catch (err) { console.error(err); }
        });
      }
    };
  })();

  /** 防抖 */
  TL.debounce = function (fn, ms) {
    var timer = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
