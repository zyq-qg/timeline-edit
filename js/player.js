/* 媒体预览：用户点了才看，只看当前这一个素材。
 *
 *   视频 / 音频  在弹窗里播放
 *   图片         放大查看，可以在新标签页打开
 *
 * 不做自动轮播、不做幻灯片——工具是编排用的，预览只是看一眼素材。
 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var KIND_LABEL = { image: '图片', video: '视频', audio: '音频' };
  var KIND_ICON = { image: '▢', video: '▶', audio: '♪' };

  var overlay = null;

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
  }

  function onKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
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
      content = TL.h('img', {
        class: 'lightbox-image',
        src: url,
        alt: opts.caption || asset.name,
        draggable: false
      });
      // 用真正的链接：浏览器自己开新标签页，不会被弹窗拦截
      actions.push(TL.h('a', {
        class: 'btn btn-small',
        href: url,
        target: '_blank',
        rel: 'noopener',
        title: '在新标签页打开这张图片'
      }, '在新标签页打开'));
      hint = (opts.caption ? opts.caption + ' · ' : '') + '按 Esc 或点空白处关闭';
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
