/* 纵向视图：时间自上而下，多条轴左右并排。
 * 与横向视图共用同一套节点卡片（renderNode），只有容器排布不同。 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  function render(store, root) {
    var page = store.activePage();
    root.dataset.orientation = 'vertical';

    var wrap = TL.h('div', { class: 'axes axes-vertical' });
    page.axes.forEach(function (axis) {
      wrap.appendChild(TL.renderAxis(store, axis, 'vertical'));
    });
    var unfiled = TL.renderUnfiled(store, page, 'vertical');
    if (unfiled) wrap.appendChild(unfiled);
    wrap.appendChild(TL.h('button', {
      class: 'add-axis',
      type: 'button',
      title: '在当前页面增加一条同级时间轴',
      onclick: function () { store.addAxis(page.id); }
    }, '＋ 时间轴'));

    // 内容放进缩放层，由 zoom 模块负责 transform 与滚动范围
    TL.zoom.install(root);
    TL.zoom.host().appendChild(wrap);
    TL.zoom.refresh();
  }

  TL.viewVertical = { render: render };
})(window);
