/* 媒体预览：用户点了才看，只看当前这一个素材。
 *
 *   视频 / 音频  在弹窗里播放
 *   图片         放大查看：滚轮缩放、拖动平移、←/→ 切换本节点的其它图片
 *
 * 不做自动轮播、不做幻灯片——工具是编排用的，预览只是看一眼素材。
 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var KIND_LABEL = { image: '图片', video: '视频', audio: '音频' };
  var KIND_ICON = { image: '▢', video: '▶', audio: '♪' };

  var overlay = null;
  /* 图片查看器的状态：缩放、平移、当前在第几张 */
  var view = {
    scale: 1,
    x: 0,
    y: 0,
    /** 同一个节点里所有能看的图片素材 ID，按显示顺序 */
    list: [],
    index: 0,
    dragging: false,
    startX: 0,
    startY: 0,
    imgEl: null,
    labelEl: null
  };
  var MIN_SCALE = 1;
  var MAX_SCALE = 8;
  /** 图片拖动时挂在 document 上的监听，关闭时要摘掉 */
  var dragCleanup = null;

  function close() {
    if (!overlay) return;
    // 先停掉播放再移除，否则声音会继续
    Array.prototype.forEach.call(overlay.querySelectorAll('video, audio'), function (el) {
      try { el.pause(); } catch (err) { /* 忽略 */ }
      el.removeAttribute('src');
    });
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
    document.removeEventListener('keydown', onKey, true);
    if (dragCleanup) { dragCleanup(); dragCleanup = null; }
    view.imgEl = null;
    view.labelEl = null;
    view.dragging = false;
  }

  function onKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!view.imgEl) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); return; }
    if (event.key === 'ArrowRight') { event.preventDefault(); step(1); return; }
    if (event.key === '0') { event.preventDefault(); resetView(); return; }
    if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomBy(0.25); return; }
    if (event.key === '-') { event.preventDefault(); zoomBy(-0.25); }
  }

  /* ------------------------------------------------------------------ */
  /* 图片查看器                                                          */
  /* ------------------------------------------------------------------ */

  function clampScale(value) {
    return Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(value * 100) / 100));
  }

  /** 把缩放与平移写到图片上。用 transform 不改 width，避免重排。 */
  function applyTransform() {
    if (!view.imgEl) return;
    view.imgEl.style.transform =
      'translate(' + view.x + 'px, ' + view.y + 'px) scale(' + view.scale + ')';
    view.imgEl.style.cursor = view.scale > 1 ? 'grab' : 'zoom-in';
    if (view.labelEl) {
      view.labelEl.textContent = Math.round(view.scale * 100) + '%';
    }
  }

  /** 放大缩小：保持图片中心不动 */
  function zoomBy(delta, origin) {
    if (!view.imgEl) return;
    var next = clampScale(view.scale + delta);
    if (next === view.scale) return;

    if (origin && view.scale > 0) {
      // 以指针位置为锚点：指针下的那个点在缩放前后落在同一处
      var ratio = next / view.scale;
      view.x = origin.x - (origin.x - view.x) * ratio;
      view.y = origin.y - (origin.y - view.y) * ratio;
    }
    view.scale = next;
    if (view.scale === 1) { view.x = 0; view.y = 0; }
    applyTransform();
  }

  function resetView() {
    view.scale = 1;
    view.x = 0;
    view.y = 0;
    applyTransform();
  }

  /** 在本节点的图片之间切换 */
  function step(delta) {
    if (view.list.length < 2) {
      TL.ui.toast('这个节点只有一张图片');
      return;
    }
    view.index = (view.index + delta + view.list.length) % view.list.length;
    showImage(view.list[view.index]);
  }

  /** 换一张图：重置缩放，更新标题 */
  function showImage(assetId) {
    var asset = TL.store.project.assets[assetId];
    var url = TL.assets.urlOf(assetId);
    if (!asset || !url) {
      TL.ui.toast('这张图片在当前会话里没有内容', 'warn');
      return;
    }
    view.scale = 1;
    view.x = 0;
    view.y = 0;
    if (view.imgEl) {
      view.imgEl.src = url;
      view.imgEl.alt = asset.name;
      applyTransform();
    }
    var title = overlay && overlay.querySelector('.dialog-player .dialog-title');
    if (title) {
      title.textContent = asset.name;
      title.title = asset.name;
    }
    var open = overlay && overlay.querySelector('.player-head-actions a.btn');
    if (open) open.href = url;
    var counter = overlay && overlay.querySelector('.player-counter');
    if (counter) counter.textContent = (view.index + 1) + ' / ' + view.list.length;
  }

  /** opts = {caption}：图片的说明文字，会显示在放大图下方 */
  function open(assetId, opts) {
    opts = opts || {};
    var asset = TL.store.project.assets[assetId];
    var url = TL.assets.urlOf(assetId);
    if (!asset || !url) {
      TL.ui.toast('这个素材在当前会话里没有内容，无法预览', 'warn');
      return;
    }
    var kind = TL.mediaKind(asset.mime);
    if (kind !== 'video' && kind !== 'audio' && kind !== 'image') {
      TL.ui.toast('只支持预览图片、视频和音频', 'warn');
      return;
    }

    close();

    var isImage = kind === 'image';
    var content;
    var actions = [];
    var hint;

    if (isImage) {
      // 收集本节点里所有图片，供 ←/→ 切换
      var nodeId = opts.nodeId || TL.store.selection.nodeId;
      var node = nodeId ? TL.store.findNode(nodeId) : null;
      view.list = [];
      if (node) {
        node.media.forEach(function (ref) {
          var a = TL.store.project.assets[ref.asset];
          if (a && TL.mediaKind(a.mime) === 'image' && TL.assets.urlOf(ref.asset)) {
            view.list.push(ref.asset);
          }
        });
      }
      if (view.list.indexOf(assetId) < 0) view.list = [assetId];
      view.index = view.list.indexOf(assetId);
      view.scale = 1;
      view.x = 0;
      view.y = 0;

      content = TL.h('img', {
        class: 'lightbox-image',
        src: url,
        alt: opts.caption || asset.name,
        draggable: false,
        onwheel: function (event) {
          event.preventDefault();
          // 滚轮每格 100 左右，换算成 0.1 的缩放步长
          var step = event.deltaY > 0 ? -0.1 : 0.1;
          var box = view.imgEl.getBoundingClientRect();
          zoomBy(step, {
            x: event.clientX - (box.left + box.width / 2),
            y: event.clientY - (box.top + box.height / 2)
          });
        },
        onmousedown: function (event) {
          if (view.scale <= 1) return;
          event.preventDefault();
          view.dragging = true;
          view.startX = event.clientX - view.x;
          view.startY = event.clientY - view.y;
          if (view.imgEl) view.imgEl.style.cursor = 'grabbing';
        },
        ondblclick: function (event) {
          event.preventDefault();
          // 双击在「适应」与「1:1 放大」之间切换
          if (view.scale === 1) zoomBy(1);
          else resetView();
        }
      });
      view.imgEl = content;
      // 用真正的链接：浏览器自己开新标签页，不会被弹窗拦截
      actions.push(TL.h('a', {
        class: 'btn btn-small',
        href: url,
        target: '_blank',
        rel: 'noopener',
        title: '在新标签页打开这张图片'
      }, '在新标签页打开'));
      // 缩放控件
      actions.push(TL.h('button', {
        class: 'btn btn-small',
        type: 'button',
        title: '缩小（-）',
        onclick: function () { zoomBy(-0.25); }
      }, '－'));
      actions.push(TL.h('span', { class: 'player-zoom-label' }, '100%'));
      actions.push(TL.h('button', {
        class: 'btn btn-small',
        type: 'button',
        title: '放大（+）',
        onclick: function () { zoomBy(0.25); }
      }, '＋'));
      actions.push(TL.h('button', {
        class: 'btn btn-small',
        type: 'button',
        title: '回到适应窗口（0）',
        onclick: resetView
      }, '适应'));

      var extra = view.list.length > 1
        ? ' · ← → 切换（' + (view.index + 1) + ' / ' + view.list.length + '）'
        : '';
      hint = (opts.caption ? opts.caption + ' · ' : '') +
        '滚轮缩放 · 放大后可拖动 · 双击切换 1:1' + extra + ' · 按 Esc 关闭';
    } else {
      content = [
        kind === 'audio' ? TL.h('span', { class: 'player-audio-icon', 'aria-hidden': 'true' },
          KIND_ICON.audio) : null,
        TL.h(kind, {
          class: 'player-media',
          src: url,
          controls: true,
          autoplay: true,
          preload: 'metadata'
        })
      ];
      hint = '按 Esc 或点空白处关闭；播放进度不会保存。';
    }

    actions.push(TL.h('button', {
      class: 'btn btn-small',
      type: 'button',
      onclick: close
    }, '关闭'));

    overlay = TL.h('div', {
      class: 'overlay',
      onmousedown: function (event) {
        if (event.target === overlay) close();
      }
    }, TL.h('div', { class: 'dialog dialog-player is-' + kind + (isImage ? ' dialog-lightbox' : '') }, [
      TL.h('div', { class: 'player-head' }, [
        TL.h('div', { class: 'player-head-main' }, [
          TL.h('span', { class: 'player-kind' }, KIND_LABEL[kind]),
          TL.h('h2', { class: 'dialog-title', title: asset.name }, asset.name)
        ]),
        TL.h('div', { class: 'player-head-actions' }, actions)
      ]),
      content,
      TL.h('p', { class: 'dialog-hint' }, hint)
    ]));

    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey, true);

    if (isImage) {
      // 拖动平移要跟着指针走，监听挂在 document 上，松手就停
      view.dragging = false;
      view.labelEl = overlay.querySelector('.player-zoom-label');
      var moveHandler = function (event) {
        if (!view.dragging) return;
        view.x = event.clientX - view.startX;
        view.y = event.clientY - view.startY;
        applyTransform();
      };
      var upHandler = function () {
        if (!view.dragging) return;
        view.dragging = false;
        if (view.imgEl) view.imgEl.style.cursor = view.scale > 1 ? 'grab' : 'zoom-in';
      };
      document.addEventListener('mousemove', moveHandler);
      document.addEventListener('mouseup', upHandler);
      // 关掉时一起摘掉，否则会一直挂在 document 上
      dragCleanup = function () {
        document.removeEventListener('mousemove', moveHandler);
        document.removeEventListener('mouseup', upHandler);
      };
      applyTransform();
    }

    if (!isImage) {
      var media = overlay.querySelector('.player-media');
      var play = media.play && media.play();
      if (play && play.catch) {
        // 浏览器可能因为没有用户手势而拒绝自动播放，这时等用户点播放键
        play.catch(function () { /* 留控件给用户 */ });
      }
    }
  }

  TL.player = { open: open, close: close, get isOpen() { return !!overlay; } };
})(window);
