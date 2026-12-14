/* 横向视图：时间自左向右，多条轴上下堆叠。
 * 与纵向视图共用同一套节点卡片（renderNode），只有容器排布不同。 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  function render(store, root) {
    var page = store.activePage();
    root.dataset.orientation = 'horizontal';

    var wrap = TL.h('div', { class: 'axes axes-horizontal' });
    page.axes.forEach(function (axis) {
      wrap.appendChild(TL.renderAxis(store, axis, 'horizontal'));
    });
    var unfiled = TL.renderUnfiled(store, page, 'horizontal');
    if (unfiled) wrap.appendChild(unfiled);
    wrap.appendChild(TL.h('button', {
      class: 'add-axis add-axis-inline',
      type: 'button',
      title: '在当前页面增加一条同级时间轴',
      onclick: function () { store.addAxis(page.id); }
    }, '＋ 时间轴'));

    TL.zoom.install(root);
    TL.zoom.host().appendChild(wrap);
    TL.zoom.refresh();
  }

  TL.viewHorizontal = { render: render };
})(window);
