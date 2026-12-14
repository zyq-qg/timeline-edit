/* 节点拖拽：同轴排序、跨轴移动、拖成子节点。
 *
 * 三种落点由指针在目标卡片上的位置决定（沿主轴方向看）：
 *   靠前 25%  → 插到它前面
 *   靠后 25%  → 插到它后面
 *   中间      → 成为它的子节点
 * 落在轴的空白处 → 追加到该轴末尾。
 * 主轴方向由画布根元素的 data-orientation 决定：纵向视图主轴自上而下，横向视图自左向右。
 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var EDGE = 0.25;
  /** 指针离画布边缘多近时开始自动滚动（像素） */
  var SCROLL_ZONE = 60;
  /** 自动滚动的最快速度（像素/帧） */
  var SCROLL_MAX = 22;

  function install(root, store) {
    var draggingId = null;
    var draggingIds = [];
    var marker = null; // {el, zone, containerId, index}
    /* 自动滚动：拖到画布边缘时自己滚，否则从第 1 个节点拖到第 40 个要松手三次。
       用 requestAnimationFrame 循环，指针一离开边缘就停。 */
    var scrollFrame = 0;
    var scrollDelta = { x: 0, y: 0 };

    /** 找到真正会滚动的那个元素：画布本身 */
    function scroller() {
      var el = root;
      while (el && el !== document.body) {
        var style = window.getComputedStyle(el);
        var canY = /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight;
        var canX = /(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth;
        if (canY || canX) return el;
        el = el.parentElement;
      }
      return null;
    }

    /** 按指针离边缘的距离算这一帧该滚多少 */
    function edgeDelta(event, host) {
      var rect = host.getBoundingClientRect();
      var delta = { x: 0, y: 0 };

      // 越靠近边缘滚得越快，线性插值到 SCROLL_MAX
      function amount(distance) {
        var ratio = 1 - Math.max(0, Math.min(distance, SCROLL_ZONE)) / SCROLL_ZONE;
        return Math.round(ratio * SCROLL_MAX);
      }

      // Alt 按着的时候用户想横向拖，纵向就别抢
      var horizontalFirst = event.altKey;

      if (event.clientY - rect.top < SCROLL_ZONE) delta.y = -amount(event.clientY - rect.top);
      else if (rect.bottom - event.clientY < SCROLL_ZONE) delta.y = amount(rect.bottom - event.clientY);

      if (event.clientX - rect.left < SCROLL_ZONE) delta.x = -amount(event.clientX - rect.left);
      else if (rect.right - event.clientX < SCROLL_ZONE) delta.x = amount(rect.right - event.clientX);

      if (horizontalFirst && delta.y && !delta.x) {
        delta.x = delta.y;
        delta.y = 0;
      }
      return delta;
    }

    function stopAutoScroll() {
      if (scrollFrame) cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
      scrollDelta = { x: 0, y: 0 };
    }

    function tick() {
      scrollFrame = 0;
      if (!draggingId) return;
      var host = scroller();
      if (!host || (!scrollDelta.x && !scrollDelta.y)) return;
      host.scrollLeft += scrollDelta.x;
      host.scrollTop += scrollDelta.y;
      // 滚动会改变卡片位置，连接线要跟着重画
      if (TL.connectors) TL.bus.emit('scrolled', null);
      scrollFrame = requestAnimationFrame(tick);
    }

    function startAutoScroll() {
      if (scrollFrame) return;
      scrollFrame = requestAnimationFrame(tick);
    }

    function clearMarker() {
      if (!marker) return;
      if (marker.el) {
        marker.el.classList.remove('drop-before', 'drop-after', 'drop-inside', 'drop-append-target');
      }
      marker = null;
    }

    function orientation() {
      return root.dataset.orientation === 'horizontal' ? 'x' : 'y';
    }

    /** 目标卡片上指针落在哪个区 */
    function zoneOf(event, el) {
      var rect = el.getBoundingClientRect();
      var ratio = orientation() === 'x'
        ? (event.clientX - rect.left) / Math.max(rect.width, 1)
        : (event.clientY - rect.top) / Math.max(rect.height, 1);
      if (ratio < EDGE) return 'before';
      if (ratio > 1 - EDGE) return 'after';
      return 'inside';
    }

    /** 拖动中的一批节点能不能放进 containerId */
    function canDropInto(containerId) {
      return store.canContain(containerId, draggingIds);
    }

    /** 目标卡片 + 区域 → 容器与位置；不合法返回 null */
    function resolve(card, zone) {
      var nodeId = card.dataset.nodeId;
      var loc = store.locate(nodeId);
      if (!loc) return null;

      if (zone === 'inside') {
        if (draggingIds.indexOf(nodeId) >= 0) return null;
        if (!canDropInto(nodeId)) return null;
        return {
          el: card,
          zone: zone,
          containerId: nodeId,
          index: store.findNode(nodeId).children.length
        };
      }

      var containerId = loc.parentId || loc.axisId;
      if (draggingIds.indexOf(containerId) >= 0) return null;
      if (!canDropInto(containerId)) return null;
      return {
        el: card,
        zone: zone,
        containerId: containerId,
        index: zone === 'before' ? loc.index : loc.index + 1
      };
    }

    /** 从事件目标向上找带指定 data 属性的元素（不越过画布根） */
    function closestWith(event, key) {
      var el = event.target;
      while (el && el !== root) {
        if (el.dataset && el.dataset[key]) return el;
        el = el.parentNode;
      }
      return null;
    }

    /** li.node 里的卡片元素 */
    function cardOf(li) {
      for (var i = 0; i < li.children.length; i++) {
        if (li.children[i].classList.contains('node-card')) return li.children[i];
      }
      return li;
    }

    /** 指针位置对应的落点；没有合法落点时返回 null */
    function candidateAt(event) {
      var li = closestWith(event, 'nodeId');
      if (li && draggingIds.indexOf(li.dataset.nodeId) < 0) {
        var card = cardOf(li);
        var zone = zoneOf(event, card);
        var candidate = resolve(card, zone);
        // 中间区不合法（目标是自己的子孙）时退到前/后
        if (!candidate && zone === 'inside') {
          candidate = resolve(card, 'after') || resolve(card, 'before');
        }
        if (candidate) return candidate;
      }

      var axisEl = closestWith(event, 'axisId');
      if (!axisEl) return null;
      var axisId = axisEl.dataset.axisId;
      if (!canDropInto(axisId)) return null;
      var list = store.containerList(axisId);
      if (!list) return null;
      return {
        el: axisEl.querySelector('.axis-body') || axisEl,
        zone: 'append',
        containerId: axisId,
        index: list.length
      };
    }

    function showMarker(candidate) {
      if (candidate.zone === 'append') {
        clearMarker();
        candidate.el.classList.add('drop-append-target');
      } else {
        if (marker && marker.el === candidate.el && marker.zone === candidate.zone) return;
        clearMarker();
        candidate.el.classList.add('drop-' + candidate.zone);
      }
      marker = candidate;
    }

    function clearDragging() {
      draggingIds.forEach(function (id) {
        var li = root.querySelector('li.node[data-node-id="' + id + '"]');
        if (li) cardOf(li).classList.remove('dragging');
      });
      draggingId = null;
      draggingIds = [];
      root.classList.remove('drag-active');
      stopAutoScroll();
      clearMarker();
    }

    /* ---------------- 拖动源 ---------------- */

    root.addEventListener('dragstart', function (event) {
      // 折叠按钮、媒体和链接按钮不是拖动源
      if (event.target.closest && event.target.closest('.node-toggle, .thumb, .chip')) {
        event.preventDefault();
        return;
      }
      var li = closestWith(event, 'nodeId');
      if (!li) return;
      draggingId = li.dataset.nodeId;
      // 拖的是选中的一批；拖一个没选中的节点时只拖它自己
      var selected = store.selectedIds();
      draggingIds = selected.indexOf(draggingId) >= 0 ? selected : [draggingId];
      draggingIds.forEach(function (id) {
        var item = root.querySelector('li.node[data-node-id="' + id + '"]');
        if (item) cardOf(item).classList.add('dragging');
      });
      root.classList.add('drag-active');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', draggingId);
      }
    });

    root.addEventListener('dragend', clearDragging);

    /* ---------------- 落点 ---------------- */

    root.addEventListener('dragover', function (event) {
      if (!draggingId) return;
      var candidate = candidateAt(event);
      if (!candidate) {
        clearMarker();
        // 落点不合法也照样自动滚动：指针在边缘时用户就是想滚过去
      } else {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        showMarker(candidate);
      }

      var host = scroller();
      if (host) {
        scrollDelta = edgeDelta(event, host);
        if (scrollDelta.x || scrollDelta.y) startAutoScroll();
        else stopAutoScroll();
      }
    });

    root.addEventListener('dragleave', function (event) {
      if (!marker || !marker.el) return;
      if (!marker.el.contains(event.relatedTarget)) clearMarker();
      // 指针离开画布：停止自动滚动，否则会一直滚下去
      if (!root.contains(event.relatedTarget)) stopAutoScroll();
    });

    root.addEventListener('drop', function (event) {
      if (!draggingId) return;
      event.preventDefault();
      var ids = draggingIds.slice();
      var target = candidateAt(event);   // 以松手位置为准，不依赖上一次 dragover
      stopAutoScroll();
      clearDragging();
      if (!target) return;
      if (store.moveNodes(ids, target.containerId, target.index)) {
        TL.bus.emit('moved', { nodeId: ids[0], ids: ids });
      }
    });
  }

  TL.dnd = { install: install };
})(typeof window !== 'undefined' ? window : globalThis);
