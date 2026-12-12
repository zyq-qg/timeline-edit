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

  function install(root, store) {
    var draggingId = null;
    var draggingIds = [];
    var marker = null; // {el, zone, containerId, index}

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
      return {
        el: axisEl.querySelector('.axis-body') || axisEl,
        zone: 'append',
        containerId: axisId,
        index: store.findAxis(axisId).axis.nodes.length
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
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      showMarker(candidate);
    });

    root.addEventListener('dragleave', function (event) {
      if (!marker || !marker.el) return;
      if (!marker.el.contains(event.relatedTarget)) clearMarker();
    });

    root.addEventListener('drop', function (event) {
      if (!draggingId) return;
      event.preventDefault();
      var ids = draggingIds.slice();
      var target = candidateAt(event);   // 以松手位置为准，不依赖上一次 dragover
      clearDragging();
      if (!target) return;
      if (store.moveNodes(ids, target.containerId, target.index)) {
        TL.bus.emit('moved', { nodeId: ids[0], ids: ids });
      }
    });
  }

  TL.dnd = { install: install };
})(typeof window !== 'undefined' ? window : globalThis);
