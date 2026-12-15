/* 纵向 / 横向两个视图共用的节点与时间轴渲染。
 * 画布每次变更都整体重建，不做局部更新。
 *
 * 布局是树形的：时间轴的顶层节点串在一条主轴上，每个顶层节点向右（横向视图为向下）
 * 展开自己的子树。连接线由 SVG 绘制（js/links.js），颜色跟随所在分支。 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var KIND_ICON = { image: '▢', video: '▶', audio: '♪', other: '?' };
  var KIND_LABEL = { image: '图片', video: '视频', audio: '音频', other: '素材' };

  /**
   * 媒体在卡片里的样子：
   *   图片  缩略图，点一下放大查看；Ctrl+点击或中键点开新标签页
   *   视频  深色播放块
   *   音频  浅色播放块，带一排波形条
   *   当前会话里没有内容（只存路径、还没关联）时显示占位块
   */
  function renderMedia(store, ref, nodeId) {
    var asset = store.project.assets[ref.asset];
    var url = TL.assets.urlOf(ref.asset);
    var kind = asset ? TL.mediaKind(asset.mime) : 'other';
    var box = TL.h('figure', { class: 'thumb thumb-' + kind });

    if (url && kind === 'image') {
      box.appendChild(TL.h('a', {
        class: 'thumb-zoom',
        href: url,
        target: '_blank',
        rel: 'noopener',
        draggable: false,
        title: '点击放大查看；Ctrl+点击或中键点开新标签页',
        onclick: function (event) {
          event.stopPropagation();
          // 按着 Ctrl / Shift / Cmd 或用中键：交给浏览器，按链接在新标签页打开
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
          event.preventDefault();
          TL.player.open(ref.asset, { caption: ref.caption, nodeId: nodeId });
        },
        onauxclick: function (event) { event.stopPropagation(); }
      }, TL.h('img', { src: url, alt: ref.caption || asset.name, draggable: false })));
    } else if (url && (kind === 'video' || kind === 'audio')) {
      box.appendChild(TL.h('button', {
        class: 'thumb-play',
        type: 'button',
        draggable: false,
        title: '播放预览：' + asset.name,
        onclick: function (event) {
          event.stopPropagation();
          TL.player.open(ref.asset, { nodeId: nodeId });
        }
      }, [
        TL.h('span', { class: 'thumb-play-main' }, [
          TL.h('span', { class: 'thumb-play-icon' }, KIND_ICON[kind]),
          TL.h('span', { class: 'thumb-play-kind' }, KIND_LABEL[kind]),
          kind === 'audio' ? TL.h('span', { class: 'thumb-wave', 'aria-hidden': 'true' },
            [TL.h('i'), TL.h('i'), TL.h('i'), TL.h('i'), TL.h('i'), TL.h('i')]) : null
        ]),
        TL.h('span', { class: 'thumb-play-name' }, asset.name)
      ]));
    } else {
      var isPlayable = kind === 'video' || kind === 'audio';
      // 占位块空间很小（50px 高），文案要短：第一行图标 + 「未关联」，
      // 第二行文件名。完整说明（哪一类、原名）放 title，悬停能看到。
      var fullName = asset ? asset.name : '素材已不存在';
      var statusText = isPlayable ? KIND_LABEL[kind] + ' · 未关联' : '未关联';
      // 三个子元素要装进数组：TL.h 的第三个参数才是 children，多传的会被丢掉
      box.appendChild(TL.h('div', {
        class: 'thumb-missing',
        title: (asset ? KIND_LABEL[kind] + '「' + fullName + '」需要重新关联' : fullName)
      }, [
        TL.h('span', { class: 'thumb-missing-icon' }, KIND_ICON[kind]),
        TL.h('span', { class: 'thumb-missing-text' }, statusText),
        asset ? TL.h('span', { class: 'thumb-missing-name' }, fullName) : null
      ]));
    }
    if (ref.caption) {
      box.appendChild(TL.h('figcaption', null, ref.caption));
    }
    return box;
  }

  /** 链接在卡片上的小标签；点了就跳转 */
  function renderLinkChip(store, nodeId, link) {
    var icon = { web: '🌐', node: '↦', axis: '⎇', file: '📄' }[link.type] || '🔗';
    var text = link.label || TL.links.describe(store, link);
    return TL.h('button', {
      class: 'chip chip-link',
      type: 'button',
      draggable: false,
      title: text,
      onclick: function (event) {
        event.stopPropagation();
        TL.links.follow(store, link, nodeId);
      }
    }, [TL.h('span', { class: 'chip-icon' }, icon), TL.h('span', { class: 'chip-text' }, text)]);
  }

  /** 正在进行中的就地改名（同一时间只有一个）：它的 finish 函数 */
  var activeRename = null;

  /**
   * 画布重绘前调用：把改名输入框里还没提交的内容存掉。
   * 返回 true 表示真的存进去了（store 会带着最新的撤销状态再渲染一次）。
   */
  function commitRename() {
    return activeRename ? activeRename(true) : false;
  }

  /** 就地改名：把标题换成输入框，回车或失焦提交，Esc 取消 */
  function beginRename(store, nodeId, labelEl) {
    var node = store.findNode(nodeId);
    if (!node || !labelEl || !labelEl.parentNode) return;
    if (activeRename) activeRename(true);

    var input = TL.h('input', {
      class: 'rename-input',
      type: 'text',
      value: node.title,
      placeholder: '节点标题'
    });
    var done = false;

    /** 结束改名。返回 true 表示提交了改动（会触发一次重绘）。 */
    function finish(save) {
      if (done) return false;
      done = true;
      if (activeRename === finish) activeRename = null;
      var value = input.value.trim();
      var changed = false;
      if (save && value !== node.title && store.findNode(nodeId)) {
        store.setField(nodeId, 'title', value);
        changed = true;
      }
      // setField 会触发重绘，输入框随之被移除；没改动时手动换回标题
      if (input.parentNode) {
        var fresh = store.findNode(nodeId);
        labelEl.textContent = (fresh && fresh.title) || '未命名节点';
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
    activeRename = finish;
    labelEl.parentNode.replaceChild(input, labelEl);
    input.focus();
    input.select();
  }

  /** 点击落在按钮、链接、输入框或媒体上：这些有自己的操作，不算「点节点」 */
  function isInteractive(el, card) {
    while (el && el !== card) {
      var tag = el.tagName;
      if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        return true;
      }
      if (el.classList && el.classList.contains('thumb')) return true;
      // 正文：双击用来选词，不该变成改名。
      // 卡片的空白处（没有文字的地方）仍然双击改名，那里本来也没东西可选。
      if (el.classList && el.classList.contains('node-body')) return true;
      el = el.parentNode;
    }
    return false;
  }

  /** 分支根（顶层节点）用饱和色，子孙用同色系的浅色 */
  function nodeColors(color, depth) {
    return {
      '--branch': color,
      '--card-bg': depth === 0 ? color : TL.tint(color, 0.62),
      '--card-fg': TL.shade(color, 0.7)
    };
  }

  /**
   * 悬停时出现在卡片四周的加号。
   * 纵向视图：下 = 在后面新增同级，上 = 在前面插入同级，右 = 新增子节点。
   * 横向视图主轴是横的，方向由 CSS 换位：右 = 之后，左 = 之前，下 = 子节点。
   */
  function quickAdd(kind, label, action) {
    return TL.h('button', {
      class: 'node-add node-add-' + kind,
      type: 'button',
      draggable: false,
      title: label,
      'aria-label': label,
      onclick: function (event) {
        event.stopPropagation();
        action();
      }
    }, '＋');
  }

  /**
   * 造一张节点卡片（不含子树）。
   * 从 renderNode 里抽出来，是为了让「只重建这一张卡」成为可能：
   * 在面板里打字时整棵树重建太贵（500 节点约 70ms/键），
   * 但卡片里的文字确实要跟着变，所以只换卡片、子树 DOM 原样留着。
   *
   * depth 为 0 表示它是时间轴上的顶层节点；color 是它实际使用的分支色。
   */
  function buildCard(store, nodeId, depth, color) {
    var node = store.findNode(nodeId);
    if (!node) return null;
    var selection = store.selection;
    var selected = selection.nodeIds.indexOf(nodeId) >= 0;
    var primary = selection.nodeId === nodeId;

    // 读屏用的名字：标题 + 时刻，空标题也有话说
    var label = (node.title || '未命名节点') + (node.time ? '，' + node.time : '');

    var title = TL.h('div', {
      class: 'node-title' + (node.title ? '' : ' is-empty'),
      title: '双击改名',
      ondblclick: function (event) {
        event.stopPropagation();
        beginRename(store, nodeId, title);
      }
    }, node.title || '未命名节点');

    var card = TL.h('div', {
      class: 'node-card' + (selected ? ' is-selected' : '') + (primary ? ' is-primary' : ''),
      draggable: true,
      // 折叠时子节点内容看不见，「正在输入」提示改挂到折叠按钮旁边（见 main.js 的 syncTypingHint）。
      // 展开时能直接看到正在改的文字，不再显示提示，免得遮住子节点或连接线。
      dataset: { nodeId: nodeId, collapsed: node.collapsed ? 'true' : 'false' },
      // roving tabindex：只有主选中项能 Tab 到，其余是 -1。
      // 否则 500 个节点就是 500 个 tab 停靠点，键盘反而更没法用。
      tabindex: primary ? '0' : '-1',
      role: 'treeitem',
      'aria-label': label,
      'aria-selected': selected ? 'true' : 'false',
      onmousedown: function (event) {
        // 双击的第二下不要选中文字：标题马上要换成输入框
        if (event.detail >= 2 && !isInteractive(event.target, event.currentTarget)) {
          event.preventDefault();
        }
      },
      onclick: function (event) {
        event.stopPropagation();
        // 双击节点：就地改标题。按点击次数（detail）判断，比 dblclick 事件可靠：
        // 第一下选中节点后画布会重绘，第二下落在新元素上，浏览器不一定把它算作双击。
        if (event.detail >= 2 && !isInteractive(event.target, event.currentTarget)) {
          // 已经在改了：别再选一次（重绘会把输入框冲掉）
          if (event.currentTarget.querySelector('.rename-input')) return;
          if (store.selection.nodeIds.indexOf(nodeId) < 0) store.select(nodeId);
          var fresh = document.querySelector('.node-card[data-node-id="' + nodeId + '"] .node-title');
          if (fresh) beginRename(store, nodeId, fresh);
          return;
        }
        store.select(nodeId, null, {
          additive: event.ctrlKey || event.metaKey,
          range: event.shiftKey
        });
      },
      oncontextmenu: function (event) {
        event.preventDefault();
        event.stopPropagation();
        // 右键一个没选中的节点：先把它选上
        if (selection.nodeIds.indexOf(nodeId) < 0) store.select(nodeId);
        TL.menu.open(event.clientX, event.clientY, TL.menu.itemsFor(store, nodeId));
      }
    }, [
      // 顶层节点在主轴上有一个圆环（圆环落在主轴上，与卡片之间不连线）
      depth === 0 ? TL.h('span', { class: 'node-anchor' }) : null,
      title,
      // 顶层节点的时刻标在主轴另一侧，其余节点标在卡片里
      node.time
        ? TL.h('div', { class: 'node-time' + (depth === 0 ? ' node-time-outside' : '') }, node.time)
        : null,
      node.body ? TL.h('div', { class: 'node-body' }, node.body) : null,
      node.media.length
        ? TL.h('div', { class: 'node-thumbs' },
            node.media.map(function (ref) { return renderMedia(store, ref, nodeId); }))
        : null,
      node.links.length
        ? TL.h('div', { class: 'node-chips' },
            node.links.map(function (link) { return renderLinkChip(store, nodeId, link); }))
        : null,
      quickAdd('before', '在前面插入同级节点', function () { TL.actions.addBefore(nodeId); }),
      quickAdd('after', '在后面新增同级节点', function () { TL.actions.addAfter(nodeId); }),
      // 子节点方向的加号顶替折叠按钮；指针移到按钮上时折叠按钮重新出现
      TL.h('span', { class: 'node-edge' }, [
        node.children.length ? TL.h('button', {
          class: 'node-toggle',
          type: 'button',
          draggable: false,
          title: node.collapsed ? '展开' : '折叠',
          'aria-label': node.collapsed ? '展开子节点' : '折叠子节点',
          // 真实鼠标按下时阻止按钮抢走面板输入框的焦点：
          // 用户正在面板里打字，顺手点折叠按钮后焦点一旦落到按钮上，
          // 既不能继续输入，折叠按钮旁也不会出现「正在输入」提示（提示只在焦点还在输入框里时显示）。
          // 键盘激活（detail === 0）不拦，Tab 到按钮上按回车/空格照常可用。
          onmousedown: function (event) { event.preventDefault(); },
          onclick: function (event) {
            event.stopPropagation();
            store.toggleCollapse(nodeId);
          }
        }, node.collapsed ? String(node.children.length) : '−') : null,
        quickAdd('child', '新增子节点', function () { TL.actions.addChild(nodeId); })
      ])
    ]);

    return card;
  }

  /**
   * 单个节点卡片（含其子树）。
   * depth 为 0 表示它是时间轴上的顶层节点；inheritedColor 是所在分支的颜色。
   */
  function renderNode(store, nodeId, depth, inheritedColor) {
    var node = store.findNode(nodeId);
    if (!node) return null;
    var color = node.color || inheritedColor;

    var card = buildCard(store, nodeId, depth, color);

    var item = TL.h('li', {
      class: 'node' + (depth === 0 ? ' node-root' : '') + (node.collapsed ? ' is-collapsed' : ''),
      dataset: { nodeId: nodeId },
      // 分支颜色挂在容器上：卡片、连接线、折叠按钮都从它继承
      style: nodeColors(color, depth)
    }, card);

    if (node.children.length && !node.collapsed) {
      item.appendChild(TL.h('ol', { class: 'node-children' },
        node.children.map(function (cid) { return renderNode(store, cid, depth + 1, color); })));
    }

    return item;
  }

  /**
   * 只重建一个节点的卡片，子树 DOM 原样保留。
   * 面板里打字走这条路：文字要立刻反映到画布上，但没必要把整棵树推倒重来。
   *
   * 返回 true 表示替换成功；false 表示这个节点当前不在画布上
   * （在别的页面、在被折叠的子树里、或者页面还没渲染），调用方要退回全量重绘。
   *
   * depth 与分支色从现有 DOM 反推：卡片自己就带着 --branch，
   * 是不是顶层看它所在的 li 有没有 node-root。这样不用重新算一遍布局。
   */
  function patchNode(store, nodeId, root) {
    if (!root || !nodeId) return false;
    var item = root.querySelector('li.node[data-node-id="' + nodeId + '"]');
    if (!item) return false;
    var oldCard = null;
    for (var i = 0; i < item.children.length; i++) {
      if (item.children[i].classList.contains('node-card')) { oldCard = item.children[i]; break; }
    }
    if (!oldCard) return false;

    var depth = item.classList.contains('node-root') ? 0 : 1;
    var node = store.findNode(nodeId);
    if (!node) return false;
    var color = node.color || item.style.getPropertyValue('--branch').trim();
    if (!color) return false;

    var card = buildCard(store, nodeId, depth, color);
    if (!card) return false;
    item.replaceChild(card, oldCard);
    return true;
  }

  /** 一条时间轴：标题 + 主轴上的顶层节点序列 */
  function renderAxis(store, axis, orientation) {
    var selected = store.selection.axisId === axis.id;
    var body = TL.h('ol', { class: 'axis-body' },
      axis.nodes.map(function (nid, index) {
        return renderNode(store, nid, 0, TL.branchColor(index));
      }));

    if (!axis.nodes.length) {
      body.appendChild(TL.h('li', { class: 'axis-empty' }, '还没有节点'));
    }

    var head = TL.h('div', { class: 'axis-head' }, [
      TL.h('button', {
        class: 'axis-title' + (selected ? ' is-selected' : ''),
        type: 'button',
        title: '选中这条时间轴；双击可改名',
        onclick: function (event) {
          event.stopPropagation();
          store.select(null, axis.id);
        },
        ondblclick: function (event) {
          event.stopPropagation();
          event.preventDefault();
          TL.actions.focusAxisTitle(axis.id);
        }
      }, axis.title || '未命名时间轴'),
      TL.h('span', { class: 'axis-count' }, axis.nodes.length + ' 个顶层节点'),
      TL.h('button', {
        class: 'axis-add',
        type: 'button',
        title: '在这条时间轴末尾新增节点',
        onclick: function (event) {
          event.stopPropagation();
          store.addNodeToAxis(axis.id);
        }
      }, '＋ 节点')
    ]);

    // 右键标题栏：轴自己的菜单（新增节点 / 粘贴 / 重命名）
    head.addEventListener('contextmenu', function (event) {
      event.preventDefault();
      event.stopPropagation();
      store.select(null, axis.id);
      TL.menu.open(event.clientX, event.clientY, TL.menu.itemsForAxis(store, axis.id));
    });

    var hasRootTimes = axis.nodes.some(function (nid) {
      var node = store.findNode(nid);
      return node && node.time;
    });

    return TL.h('section', {
      class: 'axis axis-' + orientation + (selected ? ' is-selected' : '') +
        (hasRootTimes ? ' has-root-times' : ''),
      dataset: { axisId: axis.id }
    }, [head, body]);
  }

  /**
   * 未归类区：在画布空白处粘贴出来的节点先落在这里。
   * 它们不属于任何时间轴，但能选中、编辑、拖进某条轴。
   * 没有未归类节点时整块不渲染，不占地方。
   */
  function renderUnfiled(store, page, orientation) {
    var ids = page.unfiled || [];
    if (!ids.length) return null;

    var body = TL.h('ol', { class: 'axis-body unfiled-body' },
      ids.map(function (nid, index) {
        return renderNode(store, nid, 0, TL.branchColor(index));
      }));

    var head = TL.h('div', { class: 'axis-head' }, [
      TL.h('span', { class: 'axis-title unfiled-title' }, '未归类'),
      TL.h('span', { class: 'axis-count' }, ids.length + ' 个节点'),
      TL.h('span', { class: 'unfiled-hint' }, '拖到某条时间轴上，或者右键删除')
    ]);

    var hasRootTimes = ids.some(function (nid) {
      var node = store.findNode(nid);
      return node && node.time;
    });

    return TL.h('section', {
      class: 'axis axis-' + orientation + ' axis-unfiled' +
        (hasRootTimes ? ' has-root-times' : ''),
      // 未归类区也是一个可以拖入的容器，用 unfiled:<pageId> 作标识
      dataset: { axisId: store.unfiledId(page.id) }
    }, [head, body]);
  }

  TL.renderNode = renderNode;
  TL.renderAxis = renderAxis;
  TL.renderUnfiled = renderUnfiled;
  TL.patchNode = patchNode;
  TL.beginRename = beginRename;
  TL.commitRename = commitRename;
})(window);
