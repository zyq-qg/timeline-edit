/* 打印 / 导出视图：与编辑界面分开排版，供浏览器打印成 PDF，也供导出 PNG 使用。
 * 不截图、不转图片，是真实的 DOM，所以文字可选中、素材不受跨源限制。
 * 范围由 scope 决定：当前页面 / 选中的轴 / 当前节点及其子树。 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var KIND_LABEL = { image: '图片', video: '视频', audio: '音频', other: '素材' };
  var KIND_ICON = { image: '▢', video: '▶', audio: '♪', other: '?' };

  function mediaFigure(store, ref) {
    var asset = store.project.assets[ref.asset];
    var url = TL.assets.urlOf(ref.asset);
    var kind = asset ? TL.mediaKind(asset.mime) : 'other';
    var figure = TL.h('figure', { class: 'print-figure' });
    if (url && kind === 'image') {
      // data-asset-id 让 PNG 导出能把它换成 data URL
      figure.appendChild(TL.h('img', {
        src: url,
        alt: ref.caption || asset.name,
        dataset: { assetId: ref.asset }
      }));
    } else {
      // 视频 / 音频打印不出来，用图标和文字标明是哪一类
      figure.appendChild(TL.h('div', { class: 'print-missing' },
        KIND_ICON[kind] + ' ' + (asset ? asset.name : '素材') + '（' +
        (url ? KIND_LABEL[kind] : '未关联') + '）'));
    }
    if (ref.caption) figure.appendChild(TL.h('figcaption', null, ref.caption));
    return figure;
  }

  function renderNode(store, nodeId, depth, inheritedColor) {
    var node = store.findNode(nodeId);
    if (!node) return null;
    var color = node.color || inheritedColor;

    var item = TL.h('li', {
      class: 'print-node',
      style: { '--branch': color }
    }, [
      TL.h('div', { class: 'print-node-head' }, [
        TL.h('span', { class: 'print-dot' }),
        TL.h('span', { class: 'print-node-title' }, node.title || '未命名节点'),
        node.time ? TL.h('span', { class: 'print-node-time' }, node.time) : null
      ]),
      node.body ? TL.h('div', { class: 'print-node-body' }, node.body) : null,
      node.media.length
        ? TL.h('div', { class: 'print-figures' },
            node.media.map(function (ref) { return mediaFigure(store, ref); }))
        : null,
      node.links.length
        ? TL.h('ul', { class: 'print-links' },
            node.links.map(function (link) {
              return TL.h('li', null, (link.label || TL.links.describe(store, link)) +
                '（' + ({ web: '网页', node: '节点', axis: '时间轴', file: '本地文件' })[link.type] + '）');
            }))
        : null
    ]);

    if (node.children.length) {
      item.appendChild(TL.h('ol', { class: 'print-children' },
        node.children.map(function (cid) { return renderNode(store, cid, depth + 1, color); })));
    }
    return item;
  }

  function renderAxis(store, axis) {
    return TL.h('section', { class: 'print-axis' }, [
      TL.h('h2', { class: 'print-axis-title' }, axis.title || '未命名时间轴'),
      axis.nodes.length
        ? TL.h('ol', { class: 'print-nodes' },
            axis.nodes.map(function (nid, index) {
              return renderNode(store, nid, 0, TL.branchColor(index));
            }))
        : TL.h('p', { class: 'print-empty' }, '（这条时间轴还没有节点）')
    ]);
  }

  /** 把内容渲染进容器。scope = {pageId, axisIds?, rootNodeId?} */
  function render(store, container, scope) {
    var page = store.findPage(scope.pageId) || store.activePage();
    TL.clear(container);
    container.appendChild(TL.h('header', { class: 'print-header' }, [
      TL.h('h1', { class: 'print-title' }, store.project.meta.title || '未命名项目'),
      TL.h('div', { class: 'print-meta' },
        page.title + (scope.axisIds ? ' · 已选 ' + scope.axisIds.length + ' 条时间轴' : ''))
    ]));

    if (scope.rootNodeId && store.findNode(scope.rootNodeId)) {
      var rootNode = store.findNode(scope.rootNodeId);
      container.appendChild(TL.h('ol', { class: 'print-nodes print-root' },
        renderNode(store, scope.rootNodeId, 0, rootNode.color || TL.branchColor(0))));
      return;
    }

    var axes = page.axes.filter(function (axis) {
      return !scope.axisIds || scope.axisIds.indexOf(axis.id) >= 0;
    });
    axes.forEach(function (axis) {
      container.appendChild(renderAxis(store, axis));
    });
  }

  TL.viewPrint = { render: render };
})(window);
