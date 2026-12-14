/* 粘贴增强：一个 Ctrl+V 要能接住文字大纲、图片、链接、节点。
 *
 * 为什么必须挂在 paste 事件上：剪贴板里的内容（文字、图片）只能从
 * ClipboardEvent.clipboardData 里读；navigator.clipboard.readText() 在
 * file:// 下被拒绝（NotAllowedError: Read permission denied）。
 * 而 keydown 里对 Ctrl+V 调 preventDefault 会让浏览器**根本不发** paste 事件，
 * 所以 Ctrl+V 的处理已经从 keydown 挪到这里的 paste 监听上。
 *
 * 分流规则（按用户确认的方案）：
 *   选中节点   文字→正文，媒体→媒体，链接→链接，节点→子节点
 *   空白画布   新建节点放进「未归类」区，内容按同样的规则放进去
 *   焦点在输入框  不拦截，交给浏览器原生粘贴
 */
(function (global) {
  'use strict';

  var TL = global.TL || {};

  /** 内部剪贴板写进 text/plain 的标记，用来认出「这是我们自己的节点」 */
  var NODE_MARK = 'timeline-edit:node:';
  /** 大纲里允许的列表前缀：- * + 1. 1) 一、等 */
  var BULLET = /^[\s\u3000]*(?:[-*+]|\d+[.)]|[一二三四五六七八九十]+[、.])\s+/;

  /* ------------------------------------------------------------------ */
  /* 内容识别                                                            */
  /* ------------------------------------------------------------------ */

  /** 单个网址？ */
  function asUrl(text) {
    var trimmed = String(text || '').trim();
    if (!trimmed || /\s/.test(trimmed)) return null;
    if (/^https?:\/\/[^\s]+$/i.test(trimmed)) return trimmed;
    // 不带协议的裸域名：example.com/path
    if (/^[\w-]+(\.[\w-]+)+(\/[^\s]*)?$/.test(trimmed) && !/^[a-z]:\\/i.test(trimmed)) {
      return 'https://' + trimmed;
    }
    return null;
  }

  /** 单个本地路径？ */
  function asPath(text) {
    var trimmed = String(text || '').trim();
    if (!trimmed || /\n/.test(trimmed)) return null;
    // Windows 盘符路径、UNC、Unix 绝对路径
    if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return trimmed;
    if (/^\\\\[\w.-]+\\/.test(trimmed)) return trimmed;
    if (/^\/(?:[\w.-]+\/)*[\w.-]+$/.test(trimmed) && trimmed.length > 1) return trimmed;
    return null;
  }

  /**
   * 把文字按缩进解析成节点树。
   * 返回 [{title, depth}]，解析不出层级时返回 null。
   *
   * 认这些前缀：- * + 1. 1) 一、；也认纯缩进没有前缀的列表。
   */
  function parseOutline(text) {
    var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    var rows = [];
    var sawBullet = false;

    lines.forEach(function (line) {
      if (!line.trim()) return;
      // 缩进宽度：Tab 算 4 格，全角空格算 2 格
      var indent = 0;
      for (var i = 0; i < line.length; i++) {
        var ch = line[i];
        if (ch === '\t') indent += 4;
        else if (ch === ' ') indent += 1;
        else if (ch === '\u3000') indent += 2;
        else break;
      }
      var rest = line.slice(i);
      var hadBullet = BULLET.test(rest);
      if (hadBullet) {
        sawBullet = true;
        rest = rest.replace(BULLET, '');
      }
      rows.push({ indent: indent, title: rest.trim(), bullet: hadBullet });
    });

    if (!rows.length) return null;

    // 至少要有两级缩进，或者至少两行带项目符号，才算「大纲」；
    // 否则一段普通文字不该被拆成一堆节点
    var indents = rows.map(function (r) { return r.indent; });
    var hasNesting = indents.some(function (v) { return v > indents[0]; });
    var bulletCount = rows.filter(function (r) { return r.bullet; }).length;
    if (!hasNesting && bulletCount < 2) return null;

    // 把缩进量换算成层级：收集所有出现过的缩进宽度并排序
    var levels = indents.slice().sort(function (a, b) { return a - b; })
      .filter(function (v, i, arr) { return i === 0 || v !== arr[i - 1]; });

    return rows.map(function (row) {
      return { title: row.title, depth: levels.indexOf(row.indent) };
    });
  }

  /** 从 paste 事件里认出内容类型 */
  function classify(event) {
    var dt = event.clipboardData;
    if (!dt) return { kind: 'none' };
    var types = Array.prototype.slice.call(dt.types || []);

    // 1. 文件（图片 / 视频 / 音频）
    var files = Array.prototype.slice.call(dt.files || []).filter(TL.assets.isMedia);
    if (files.length) return { kind: 'media', files: files };

    // 2. 我们自己的节点
    var plain = '';
    try { plain = dt.getData('text/plain') || ''; } catch (err) { plain = ''; }
    if (plain.indexOf(NODE_MARK) === 0) {
      return { kind: 'nodes', ids: plain.slice(NODE_MARK.length).split(',') };
    }

    // 3. 网页链接 / 本地路径（单行）
    var url = asUrl(plain);
    if (url) return { kind: 'url', url: url };
    var path = asPath(plain);
    if (path) return { kind: 'path', path: path };

    // 4. 大纲
    var outline = parseOutline(plain);
    if (outline) return { kind: 'outline', rows: outline };

    // 5. 普通文字
    if (plain.trim()) return { kind: 'text', text: plain };
    return { kind: 'none' };
  }

  /* ------------------------------------------------------------------ */
  /* 落地                                                                */
  /* ------------------------------------------------------------------ */

  /** 把内容放进指定节点；返回一条说明文字，用来提示用户 */
  function fillNode(store, nodeId, content) {
    var node = store.findNode(nodeId);
    if (!node) return '';

    if (content.kind === 'text') {
      // 已有正文就接在后面，别把原文覆盖掉
      var existing = node.body ? node.body.replace(/\s*$/, '') + '\n' : '';
      store.setField(nodeId, 'body', existing + content.text);
      return '文字已放进正文';
    }

    if (content.kind === 'outline') {
      return addOutline(store, nodeId, content.rows);
    }

    if (content.kind === 'url') {
      store.addLink(nodeId, { type: 'web', target: content.url, label: '' });
      return '已添加网页链接';
    }

    if (content.kind === 'path') {
      store.addLink(nodeId, { type: 'file', target: content.path, label: '' });
      return '已添加本地文件链接';
    }

    if (content.kind === 'nodes') {
      return pasteNodesAsChildren(store, nodeId, content.ids);
    }

    if (content.kind === 'media') {
      return importMedia(store, nodeId, content.files);
    }

    return '';
  }

  /**
   * 节点粘贴成子节点（按用户确认的方案）。
   * 剪贴板里存的是整棵子树，这里把它接成目标的子节点。
   */
  function pasteNodesAsChildren(store, nodeId, ids) {
    if (!store.clipboard) return '剪贴板里没有可粘贴的节点';
    // 先把剪贴板收窄成这次要贴的那几个根，再贴到目标下面
    var before = store.findNode(nodeId).children.length;
    var result = store.paste({ nodeId: nodeId, asChild: true });
    if (!result) return '没有可以粘贴的位置';
    var after = store.findNode(nodeId).children.length;
    if (after <= before) return '没有粘进来';
    return '已粘贴 ' + (after - before) + ' 个节点作为子节点';
  }

  /**
   * 大纲 → 节点树。
   * 第一层挂在目标节点下面，后续按缩进往下挂。
   *
   * 整棵树算一步撤销：这里连续调 addChild / setField，各自都会压一次快照，
   * 撤销一次只退一个节点显然不合理。用 TL.batch 把它们并成一步。
   */
  function addOutline(store, parentId, rows) {
    if (!rows.length) return '';
    var made = 0;
    /* stack[depth] = 该层级最近一个节点的 ID。
       每遇到一行，先把比它更深的层级砍掉（那些分支已经结束了），
       然后挂到 stack[depth - 1]（depth 为 0 时挂到目标节点）。 */
    var stack = [];

    store.batch('粘贴大纲', function () {
      rows.forEach(function (row) {
        var depth = Math.max(0, row.depth);
        // 砍掉比当前行更深的层级
        stack.length = Math.min(stack.length, depth);
        var parent = depth === 0 ? parentId : (stack[depth - 1] || parentId);

        var id = store.addChild(parent);
        if (!id) return;
        store.setField(id, 'title', row.title);
        made++;
        stack[depth] = id;
      });
    });

    return '已按大纲新建 ' + made + ' 个节点';
  }

  /** 媒体：沿用导入时的「嵌入 / 只存路径」询问 */
  function importMedia(store, nodeId, files) {
    return TL.importer.pasteFiles(nodeId, files).then(function (result) {
      if (!result || !result.added) return '没有导入任何媒体';
      return '已导入 ' + result.added + ' 个媒体';
    });
  }

  /* ------------------------------------------------------------------ */
  /* 主流程                                                              */
  /* ------------------------------------------------------------------ */

  /** 焦点在可编辑控件里时不接管，交给浏览器原生粘贴 */
  function inEditable() {
    var el = document.activeElement;
    if (!el || !el.tagName) return false;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return true;
    if (el.isContentEditable) return true;
    return false;
  }

  /** 处理一次粘贴。返回 Promise<boolean>：true 表示我们处理了 */
  function handle(store, event) {
    if (inEditable()) return Promise.resolve(false);
    var content = classify(event);
    if (content.kind === 'none') return Promise.resolve(false);

    event.preventDefault();

    var targetId = store.selection.nodeId;
    var onCanvas = targetId && store.findNode(targetId);

    // 空白画布：新建一个未归类节点，再把内容放进去
    if (!onCanvas) {
      var pageId = store.activePage().id;
      var newId = store.addUnfiled(pageId);
      if (!newId) return Promise.resolve(false);
      var message = fillNode(store, newId, content);
      TL.ui.toast(message
        ? message + '（已放进「未归类」，拖到时间轴上即可归类）'
        : '已新建一个未归类节点', 'warn');
      return Promise.resolve(true);
    }

    var done = fillNode(store, targetId, content);
    // fillNode 对媒体返回的是 Promise
    if (done && typeof done.then === 'function') {
      return done.then(function (message) {
        TL.ui.toast(message || '已粘贴');
        return true;
      });
    }
    TL.ui.toast(done || '没有可粘贴的内容', done ? '' : 'warn');
    return Promise.resolve(true);
  }

  /**
   * 挂到 document 上。
   * 用捕获阶段：先于浏览器默认行为拿到事件，也先于页面上别的 paste 监听。
   */
  function install(store) {
    document.addEventListener('paste', function (event) {
      // 弹窗、预览、搜索面板打开时不接管
      if (TL.ui.openCount > 0 || TL.player.isOpen || TL.search.isOpen) return;
      handle(store, event);
    }, true);
  }

  /**
   * 把一批节点写进剪贴板，带上我们的标记。
   * 这样在同一个页面里 Ctrl+C → Ctrl+V 时能认出「这是节点」而不是普通文字。
   */
  function writeNodes(ids) {
    if (!navigator.clipboard || !navigator.clipboard.writeText) return;
    navigator.clipboard.writeText(NODE_MARK + ids.join(',')).catch(function () {
      // 没有剪贴板权限就算了：内部剪贴板仍然在内存里，粘贴照常可用
    });
  }

  TL.paste = {
    install: install,
    handle: handle,
    classify: classify,
    parseOutline: parseOutline,
    writeNodes: writeNodes,
    NODE_MARK: NODE_MARK
  };
})(window);
