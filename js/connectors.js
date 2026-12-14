/* 连接线：用 SVG 绘制，浏览器排完版后量出卡片位置再画。
 *
 * 不用 CSS 伪元素画线，是因为首尾子节点要各写一套特例规则，容易出现缺口和钩子。
 * 这里每个子节点走同一套画法，样式切换也只是换一个路径生成函数。
 *
 * 纵向视图：父卡片右缘中点 → 子卡片左缘中点。
 * 横向视图：父卡片下缘中点 → 子卡片上缘中点。
 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var RADIUS = 12;

  function svgEl(name, attrs) {
    var el = document.createElementNS(SVG_NS, name);
    Object.keys(attrs).forEach(function (key) { el.setAttribute(key, attrs[key]); });
    return el;
  }

  /**
   * 生成一条从 (x1,y1) 到 (x2,y2) 的路径。
   *
   * 两种视图只在「主方向」上不同：纵向视图先横后竖，横向视图先竖后横。
   * 所以先把端点换算成 (a, c)——a 沿主方向、c 沿交叉方向——在 (a,c) 里
   * 写一套画法，再换算回 x/y。
   */
  function buildPath(style, x1, y1, x2, y2, vertical) {
    var f = function (n) { return Math.round(n * 10) / 10; };

    var a1 = vertical ? x1 : y1;
    var c1 = vertical ? y1 : x1;
    var a2 = vertical ? x2 : y2;
    var c2 = vertical ? y2 : x2;
    var p = function (a, c) {
      return vertical ? f(a) + ' ' + f(c) : f(c) + ' ' + f(a);
    };

    var mid = (a1 + a2) / 2;
    var across = c2 - c1;

    if (style === 'straight') {
      return 'M' + p(a1, c1) + 'L' + p(a2, c2);
    }

    if (style === 'curve') {
      return 'M' + p(a1, c1) +
        'C' + p(mid, c1) + ' ' + p(mid, c2) + ' ' + p(a2, c2);
    }

    if (style === 'orthogonal') {
      return 'M' + p(a1, c1) +
        'L' + p(mid, c1) + 'L' + p(mid, c2) + 'L' + p(a2, c2);
    }

    // rounded：直角折线，两个拐角倒圆
    var r = Math.max(0, Math.min(RADIUS, Math.abs(across) / 2, Math.abs(a2 - a1) / 2));
    var s = across >= 0 ? 1 : -1;
    return 'M' + p(a1, c1) +
      'L' + p(mid - r, c1) +
      'Q' + p(mid, c1) + ' ' + p(mid, c1 + s * r) +
      'L' + p(mid, c2 - s * r) +
      'Q' + p(mid, c2) + ' ' + p(mid + r, c2) +
      'L' + p(a2, c2);
  }

  function install(root, store) {
    var svg = null;
    var observer = null;
    var frame = 0;

    function ensureSvg(host) {
      if (svg && svg.parentNode === host) return svg;
      svg = svgEl('svg', { class: 'links', 'aria-hidden': 'true' });
      host.insertBefore(svg, host.firstChild);
      return svg;
    }

    function cardOf(li) {
      for (var i = 0; i < li.children.length; i++) {
        if (li.children[i].classList.contains('node-card')) return li.children[i];
      }
      return null;
    }

    /**
     * 画一条时间轴内的全部连接线。
     * ox/oy 是 SVG 画布左上角在视口中的位置，scale 是画布当前的缩放比例。
     *
     * 卡片位置来自 getBoundingClientRect，拿到的是**缩放后**的屏幕坐标；
     * SVG 的坐标系是它自己的用户单位，不跟着 CSS transform 变。
     * 所以要把距离除以 scale，换算回未缩放的坐标。
     */
    function drawAxis(axisEl, vertical, style, ox, oy, scale) {
      var lists = axisEl.querySelectorAll('.node-children');
      Array.prototype.forEach.call(lists, function (list) {
        var parentLi = list.parentNode;
        var parentCard = cardOf(parentLi);
        if (!parentCard) return;
        var color = parentLi.style.getPropertyValue('--branch').trim() || '#cccccc';
        var pr = parentCard.getBoundingClientRect();
        var x1 = ((vertical ? pr.right : pr.left + pr.width / 2) - ox) / scale;
        var y1 = ((vertical ? pr.top + pr.height / 2 : pr.bottom) - oy) / scale;

        Array.prototype.forEach.call(list.children, function (li) {
          if (!li.classList.contains('node')) return;
          var card = cardOf(li);
          if (!card) return;
          var cr = card.getBoundingClientRect();
          var x2 = ((vertical ? cr.left : cr.left + cr.width / 2) - ox) / scale;
          var y2 = ((vertical ? cr.top + cr.height / 2 : cr.top) - oy) / scale;
          svg.appendChild(svgEl('path', {
            class: 'link',
            d: buildPath(style, x1, y1, x2, y2, vertical),
            stroke: color
          }));
        });
      });
    }

    function draw() {
      frame = 0;
      var host = root.querySelector('.axes');
      if (!host) return;
      svg = ensureSvg(host);
      while (svg.firstChild) svg.removeChild(svg.firstChild);

      var vertical = root.dataset.orientation !== 'horizontal';
      var style = TL.connectorStyle(store.project.settings.connector);
      // getBoundingClientRect 给的是视口坐标，SVG 的坐标系从画布左上角算起，要减掉偏移
      var base = host.getBoundingClientRect();
      // 画布可能被缩放过：屏幕上的 1px 只对应 SVG 里的 1/scale 个单位
      var scale = (TL.zoom && TL.zoom.get()) || 1;

      Array.prototype.forEach.call(host.querySelectorAll('.axis'), function (axisEl) {
        drawAxis(axisEl, vertical, style, base.left, base.top, scale);
      });

      // SVG 自己的尺寸用未缩放的布局尺寸，它会被 stage 的 transform 一起缩放
      svg.setAttribute('width', Math.ceil(host.offsetWidth));
      svg.setAttribute('height', Math.ceil(host.offsetHeight));
    }

    function schedule() {
      if (frame) return;
      frame = requestAnimationFrame(draw);
    }

    /** 重新挂监听：每次重绘后卡片都是新元素 */
    function observe() {
      if (observer) observer.disconnect();
      if (typeof ResizeObserver === 'undefined') return;
      observer = new ResizeObserver(schedule);
      observer.observe(root);
      Array.prototype.forEach.call(root.querySelectorAll('.node-card, .axes'), function (el) {
        observer.observe(el);
      });
    }

    function refresh() {
      observe();
      draw();
    }

    window.addEventListener('resize', schedule);
    // 字体到位后卡片尺寸会变
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(schedule).catch(function () { /* 忽略 */ });
    }
    // 图片解码完成后卡片高度才最终确定
    root.addEventListener('load', schedule, true);

    return { refresh: refresh, schedule: schedule };
  }

  TL.connectors = { install: install, buildPath: buildPath };
})(window);
