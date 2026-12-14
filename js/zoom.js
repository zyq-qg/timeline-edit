/* 画布缩放：Ctrl+= / Ctrl+- / Ctrl+0，顶栏也有按钮。
 *
 * 结构：
 *   .canvas           滚动容器
 *   └ .canvas-sizer   宽高 = 内容尺寸 × scale，撑出正确的滚动范围
 *     └ .canvas-stage  transform: scale()，transform-origin: 0 0
 *       └ .axes       视图渲染出来的内容
 *
 * 为什么要有 sizer 这一层：transform 不会改变元素的布局尺寸，
 * 只缩放它，滚动条就会按「没缩放的大小」算——缩小后右边空一大片，放大后滚不到底。
 * 用 offsetWidth / offsetHeight（不受 transform 影响）量出内容真实尺寸，
 * 反推 sizer 的宽高，滚动条才准。
 *
 * 缩放比例只在本次会话有效，不写进项目文件——它是「我现在想怎么看」，
 * 不是项目内容，换台电脑打开不该被别人的缩放比例影响。
 */
(function (global) {
  'use strict';

  var TL = global.TL || {};

  var MIN_SCALE = 0.3;
  var MAX_SCALE = 2.5;
  /** 每次点按钮 / 按快捷键的步长 */
  var STEP = 0.1;

  var scale = 1;
  var canvas = null;
  var sizer = null;
  var stage = null;
  var onChange = null;

  /** 把比例夹到允许区间，并去掉浮点误差（0.30000000000000004 这种） */
  function clamp(value) {
    var next = Math.round(value * 100) / 100;
    return Math.max(MIN_SCALE, Math.min(MAX_SCALE, next));
  }

  /** 重新算 sizer 的尺寸并应用 transform */
  function apply() {
    if (!canvas || !stage || !sizer) return;
    var content = stage.firstElementChild;
    // 没有内容（空页面）时用 stage 自己，避免 sizer 变成 0
    var host = content || stage;
    var width = host.offsetWidth;
    var height = host.offsetHeight;

    // offsetWidth 是未缩放的布局尺寸，乘上比例就是屏幕上占的尺寸
    sizer.style.width = Math.ceil(width * scale) + 'px';
    sizer.style.height = Math.ceil(height * scale) + 'px';
    stage.style.transform = scale === 1 ? '' : 'scale(' + scale + ')';
    canvas.dataset.scale = String(scale);
    if (onChange) onChange(scale);
  }

  /**
   * 挂到画布上。每次视图重绘后调用 refresh() 重新量尺寸。
   * opts.onChange(scale) 用来同步顶栏的百分比显示。
   */
  function install(canvasEl, opts) {
    opts = opts || {};
    canvas = canvasEl;
    // 视图每次重绘都会调 install，回调只在第一次（或调用方显式传入时）设一次，
    // 否则第二次 install 没带 onChange 就把顶栏的同步回调冲掉了
    if (opts.onChange) onChange = opts.onChange;

    // 清掉上次装的层，重新搭（视图重绘会把 canvas 内容清空）
    TL.clear(canvas);
    sizer = TL.h('div', { class: 'canvas-sizer' });
    stage = TL.h('div', { class: 'canvas-stage' });
    sizer.appendChild(stage);
    canvas.appendChild(sizer);
    apply();
  }

  /** 视图把内容渲染到哪：调用方拿到这个元素往里塞东西 */
  function host() {
    return stage;
  }

  /** 视图重绘后调用：内容尺寸变了，重新量一遍 */
  function refresh() {
    apply();
  }

  function set(value) {
    var next = clamp(value);
    if (next === scale) return scale;
    scale = next;
    apply();
    return scale;
  }

  function get() {
    return scale;
  }

  function zoomIn() { return set(scale + STEP); }
  function zoomOut() { return set(scale - STEP); }
  function reset() { return set(1); }

  /**
   * 适应窗口：让内容刚好铺满可视区域。
   * 只在「内容比可视区域大」时缩小；内容本来就小就保持 100%，
   * 否则一张三个节点的图会被放得巨大。
   */
  function fit() {
    if (!canvas || !stage) return scale;
    var content = stage.firstElementChild;
    if (!content) return set(1);
    var width = content.offsetWidth;
    var height = content.offsetHeight;
    if (!width || !height) return set(1);

    // clientWidth 含内边距，减掉左右 padding 才是可用宽度
    var style = getComputedStyle(canvas);
    var padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    var padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    var availW = canvas.clientWidth - padX;
    var availH = canvas.clientHeight - padY;
    if (availW <= 0 || availH <= 0) return scale;

    var ratio = Math.min(availW / width, availH / height);
    return set(ratio > 1 ? 1 : ratio);
  }

  TL.zoom = {
    install: install,
    host: host,
    refresh: refresh,
    set: set,
    get: get,
    zoomIn: zoomIn,
    zoomOut: zoomOut,
    reset: reset,
    fit: fit,
    MIN_SCALE: MIN_SCALE,
    MAX_SCALE: MAX_SCALE
  };
})(window);
