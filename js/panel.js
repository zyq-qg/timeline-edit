/* 右侧属性面板：选中节点时编辑节点，多选时批量操作，
 * 选中轴时编辑轴，都没选时显示项目与页面。 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var COLOR_LABELS = ['自动', '珊瑚红', '杏橙', '鹅黄', '薄荷绿', '天蓝', '淡紫', '粉', '青灰'];
  var KIND_LABEL = { image: '图片', video: '视频', audio: '音频', other: '素材' };
  var KIND_ICON = { image: '▢', video: '▶', audio: '♪', other: '?' };
  var LINK_LABEL = { web: '网页', node: '节点', axis: '时间轴', file: '本地文件' };

  function field(label, control, hint) {
    return TL.h('label', { class: 'field' }, [
      TL.h('span', { class: 'field-label' }, label),
      control,
      hint ? TL.h('span', { class: 'field-hint' }, hint) : null
    ]);
  }

  /**
   * 单行输入框。field 是这个控件在面板里的身份（如 'title'），
   * 面板整块重建后靠它把焦点和光标位置找回来（见 main.js 的 restorePanelFocus）。
   */
  function textInput(value, placeholder, onInput, field) {
    return TL.h('input', {
      class: 'input',
      type: 'text',
      value: value,
      placeholder: placeholder || '',
      dataset: field ? { field: field } : null,
      oninput: function (event) { onInput(event.target.value); }
    });
  }

  function textArea(value, placeholder, onInput, field) {
    return TL.h('textarea', {
      class: 'input textarea',
      rows: 5,
      placeholder: placeholder || '',
      dataset: field ? { field: field } : null,
      oninput: function (event) { onInput(event.target.value); }
    }, value);
  }

  function select(options, value, onChange) {
    return TL.h('select', {
      class: 'input',
      onchange: function (event) { onChange(event.target.value); }
    }, options.map(function (option) {
      return TL.h('option', { value: option.value, selected: option.value === value }, option.label);
    }));
  }

  /** 节点所在分支的颜色（「自动」色块要显示它） */
  function autoColorOf(store, nodeId) {
    var loc = store.locate(nodeId);
    if (!loc) return TL.branchColor(0);
    var axis = store.findAxis(loc.axisId);
    if (!axis) return TL.branchColor(0);
    var top = nodeId;
    while (top) {
      var l = store.locate(top);
      if (!l || !l.parentId) break;
      top = l.parentId;
    }
    var index = axis.axis.nodes.indexOf(top);
    return TL.branchColor(index >= 0 ? index : 0);
  }

  function swatchRow(current, autoColor, onPick) {
    return TL.h('div', { class: 'swatches' },
      TL.COLOR_CHOICES.map(function (value, i) {
        var shown = value || autoColor;
        return TL.h('button', {
          class: 'swatch' + (current === value ? ' is-active' : '') + (value ? '' : ' swatch-auto'),
          type: 'button',
          title: COLOR_LABELS[i] || shown,
          'aria-label': '标记色：' + (COLOR_LABELS[i] || shown),
          style: { '--swatch': shown },
          onclick: function () { onPick(value); }
        });
      }));
  }

  /* ------------------------------------------------------------------ */
  /* 媒体                                                                */
  /* ------------------------------------------------------------------ */

  function mediaRow(store, node, index) {
    var ref = node.media[index];
    var asset = store.project.assets[ref.asset];
    var url = TL.assets.urlOf(ref.asset);
    var linked = TL.assets.has(ref.asset);
    var kind = asset ? TL.mediaKind(asset.mime) : 'other';
    var playable = url && (kind === 'video' || kind === 'audio');

    // 图片的缩略图点一下放大查看；视频 / 音频用不同的底色和图标
    var preview;
    if (url && kind === 'image') {
      preview = TL.h('button', {
        class: 'panel-thumb-btn',
        type: 'button',
        title: '放大查看',
        onclick: function () { TL.player.open(ref.asset, { caption: ref.caption, nodeId: node.id }); }
      }, TL.h('img', { class: 'panel-thumb', src: url, alt: ref.caption || asset.name }));
    } else {
      preview = TL.h('div', { class: 'panel-thumb panel-thumb-missing is-' + kind },
        linked ? [
          TL.h('span', { class: 'panel-thumb-icon' }, KIND_ICON[kind]),
          TL.h('span', null, KIND_LABEL[kind])
        ] : '未关联');
    }

    return TL.h('li', { class: 'panel-image' }, [
      preview,
      TL.h('div', { class: 'panel-image-main' }, [
        TL.h('div', { class: 'panel-image-name' }, [
          asset.name,
          TL.h('span', { class: 'badge ' + (asset.mode === 'embed' ? 'badge-embed' : 'badge-path') },
            asset.mode === 'embed' ? '嵌入' : '仅路径')
        ]),
        textInput(ref.caption, '说明（可留空）', function (value) {
          store.setMediaCaption(node.id, index, value);
        }, 'media:' + index),
        TL.h('div', { class: 'panel-image-actions' }, [
          url && kind === 'image' ? TL.h('a', {
            class: 'btn btn-small',
            href: url,
            target: '_blank',
            rel: 'noopener',
            title: '在新标签页打开这张图片'
          }, '新标签页打开') : null,
          playable ? TL.h('button', {
            class: 'btn btn-small',
            type: 'button',
            onclick: function () { TL.player.open(ref.asset, { nodeId: node.id }); }
          }, kind === 'video' ? '播放视频' : '播放音频') : null,
          linked ? null : TL.h('button', {
            class: 'btn btn-small',
            type: 'button',
            onclick: function () { TL.importer.relink(); }
          }, '重新关联')
        ])
      ]),
      TL.h('button', {
        class: 'icon-btn',
        type: 'button',
        title: '移除这个媒体',
        'aria-label': '移除这个媒体',
        onclick: function () { store.removeMedia(node.id, index); }
      }, '×')
    ]);
  }

  /* ------------------------------------------------------------------ */
  /* 链接                                                                */
  /* ------------------------------------------------------------------ */

  /** 选节点 / 选时间轴的候选列表 */
  function targetOptions(store, type, selfId) {
    var options = [{ value: '', label: '请选择…' }];
    if (type === 'node') {
      store.pageOrder().forEach(function (id) {
        if (id === selfId) return;
        var node = store.findNode(id);
        if (node) options.push({ value: id, label: TL.links.nodePath(store, id) });
      });
    } else if (type === 'axis') {
      store.project.pages.forEach(function (page) {
        page.axes.forEach(function (axis) {
          options.push({ value: axis.id, label: page.title + ' / ' + axis.title });
        });
      });
    }
    return options;
  }

  /**
   * 一条链接的编辑行。
   *
   * 三个控件（类型 / 目标 / 显示文字）任何一个变了，都按控件里当前的值整体提交一次，
   * 连续改多个字段不会互相覆盖。提交带 origin:'panel'，打字时面板不重建，输入框不会丢焦点。
   *
   * 换了类型但目标还没填时，这一行先按新类型显示并标成「未填目标」，
   * 存进项目的仍是原来那条链接；目标填好后才替换。
   */
  function linkRow(store, node, index) {
    var nodeId = node.id;
    var draftType = null;     // 界面上显示的类型；存进项目的类型见 stored().type
    var row = TL.h('li', { class: 'panel-link' });
    var typeControl = null;
    var targetControl = null;
    var labelControl = null;
    var openButton = null;

    function stored() {
      var current = store.findNode(nodeId);
      return current && current.links[index];
    }

    /** 按三个控件里当前的值提交；field 是刚改动的控件，用来合并撤销步骤 */
    function commit(field) {
      var next = {
        type: typeControl.value,
        target: targetControl.value.trim(),
        label: labelControl.value
      };
      var complete = !!next.target;
      if (complete) {
        store.setLink(nodeId, index, next, { origin: 'panel', field: field });
        var link = stored();
        if (link && link.type === next.type) draftType = null;
      }
      row.classList.toggle('is-incomplete', !complete);
      openButton.disabled = !complete;
    }

    function build() {
      var link = stored();
      if (!link) return;
      var fresh = !!draftType && draftType !== link.type;   // 新类型还没有目标
      var type = fresh ? draftType : link.type;
      var target = fresh ? '' : link.target;

      typeControl = select(TL.links.typeOptions(), type, function (value) {
        draftType = value === stored().type ? null : value;
        TL.clear(row);
        build();
        typeControl.focus();
      });

      if (type === 'web') {
        targetControl = textInput(target, 'https://…', function () { commit('target'); },
          'link:' + index + ':target');
      } else if (type === 'file') {
        targetControl = textInput(target, '例如 D:\\文档\\a.pdf', function () { commit('target'); },
          'link:' + index + ':target');
      } else {
        targetControl = select(targetOptions(store, type, nodeId), target, function () {
          commit('target');
        });
      }
      labelControl = textInput(link.label, '显示文字（可留空）', function () { commit('label'); },
        'link:' + index + ':label');
      openButton = TL.h('button', {
        class: 'btn btn-small',
        type: 'button',
        onclick: function () {
          var current = stored();
          if (current) TL.links.follow(store, current, nodeId);
        }
      }, '打开');

      row.classList.toggle('is-incomplete', fresh);
      openButton.disabled = fresh;

      row.appendChild(TL.h('div', { class: 'panel-link-head' }, [
        typeControl,
        TL.h('button', {
          class: 'icon-btn',
          type: 'button',
          title: '移除这个链接',
          'aria-label': '移除这个链接',
          onclick: function () { store.removeLink(nodeId, index); }
        }, '×')
      ]));
      row.appendChild(targetControl);
      row.appendChild(labelControl);
      row.appendChild(openButton);
      row.appendChild(TL.h('span', { class: 'panel-link-hint' }, '请先填写链接目标，填好后才会替换原来的链接'));
    }

    build();
    return row;
  }

  /** 新增链接：先让用户选类型和目标 */
  function addLinkDialog(store, nodeId) {
    var state = { type: 'web', target: '', label: '' };
    var body = TL.h('div', null);

    function rerender() {
      TL.clear(body).appendChild(TL.h('div', null, [
        field('类型', select(TL.links.typeOptions(), state.type, function (value) {
          state.type = value;
          state.target = '';     // 换类型后目标要重新选
          rerender();
        })),
        field('目标', targetControl()),
        field('显示文字', textInput(state.label, '可留空，默认显示目标', function (value) {
          state.label = value;
        }))
      ]));
    }

    function targetControl() {
      if (state.type === 'web') {
        return textInput(state.target, 'https://…', function (value) { state.target = value.trim(); });
      }
      if (state.type === 'file') {
        return textInput(state.target, '例如 D:\\文档\\a.pdf', function (value) {
          state.target = value.trim();
        });
      }
      return select(targetOptions(store, state.type, nodeId), state.target, function (value) {
        state.target = value;
      });
    }

    rerender();

    return TL.ui.dialog({
      title: '添加链接',
      content: body,
      actions: [
        { label: '取消', value: null },
        { label: '添加', value: 'go', primary: true }
      ],
      dismissValue: null
    }).then(function (result) {
      if (result !== 'go') return;
      if (!store.addLink(nodeId, { type: state.type, target: state.target, label: state.label })) {
        TL.ui.toast('请先填写链接目标', 'warn');
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* 节点                                                                */
  /* ------------------------------------------------------------------ */

  function nodePanel(store, node) {
    var loc = store.locate(node.id);
    var subtree = store.subtreeIds(node.id).length - 1;

    return [
      TL.h('h2', { class: 'panel-title' }, '节点'),
      field('标题', textInput(node.title, '例如：出发', function (value) {
        store.setField(node.id, 'title', value);
      }, 'title')),
      field('时刻', textInput(node.time, '例如：2026-03-01 09:30', function (value) {
        store.setField(node.id, 'time', value);
      }, 'time'), '只是备注文字，不影响排序'),
      field('正文', textArea(node.body, '补充说明…', function (value) {
        store.setField(node.id, 'body', value);
      }, 'body')),
      field('标记色', swatchRow(node.color, autoColorOf(store, node.id), function (value) {
        store.setField(node.id, 'color', value);
      }), '默认跟随所在分支的颜色；可以单独指定'),

      TL.h('div', { class: 'panel-section' }, [
        TL.h('div', { class: 'panel-section-head' }, [
          TL.h('span', { class: 'field-label' }, '媒体（' + node.media.length + '）'),
          TL.h('span', { class: 'panel-section-actions' }, [
            TL.h('button', {
              class: 'btn btn-small',
              type: 'button',
              onclick: function () { TL.importer.importMedia(node.id, 'image/*'); }
            }, '＋ 图片'),
            TL.h('button', {
              class: 'btn btn-small',
              type: 'button',
              onclick: function () { TL.importer.importMedia(node.id, 'video/*,audio/*'); }
            }, '＋ 视频 / 音频')
          ])
        ]),
        node.media.length
          ? TL.h('ul', { class: 'panel-images' },
              node.media.map(function (ref, index) { return mediaRow(store, node, index); }))
          : TL.h('p', { class: 'panel-hint' }, '可以把图片、视频、音频文件直接拖到节点上')
      ]),

      TL.h('div', { class: 'panel-section' }, [
        TL.h('div', { class: 'panel-section-head' }, [
          TL.h('span', { class: 'field-label' }, '链接（' + node.links.length + '）'),
          TL.h('button', {
            class: 'btn btn-small',
            type: 'button',
            onclick: function () { addLinkDialog(store, node.id); }
          }, '＋ 链接')
        ]),
        node.links.length
          ? TL.h('ul', { class: 'panel-links' },
              node.links.map(function (link, index) { return linkRow(store, node, index); }))
          : TL.h('p', { class: 'panel-hint' }, '可以链接到网页、别的节点、时间轴或本地文件')
      ]),

      TL.h('div', { class: 'panel-section' }, [
        TL.h('div', { class: 'panel-section-head' }, [
          TL.h('span', { class: 'field-label' }, '子节点（' + node.children.length + '）'),
          TL.h('button', {
            class: 'btn btn-small',
            type: 'button',
            onclick: function () { store.addChild(node.id); }
          }, '＋ 子节点')
        ]),
        TL.h('p', { class: 'panel-hint' },
          loc && loc.parentId ? '它是一个子节点' : '它是这条时间轴的顶层节点')
      ]),

      TL.h('div', { class: 'panel-footer' }, [
        TL.h('button', {
          class: 'btn btn-small',
          type: 'button',
          onclick: function () { store.addSiblingBefore(node.id); }
        }, '在前面插入同级节点'),
        TL.h('button', {
          class: 'btn btn-small',
          type: 'button',
          onclick: function () { store.addSibling(node.id); }
        }, '在后面新增同级节点'),
        TL.h('button', {
          class: 'btn btn-small btn-danger',
          type: 'button',
          onclick: function () { TL.actions.remove(); }
        }, subtree ? '删除（含 ' + subtree + ' 个下级节点）' : '删除节点')
      ])
    ];
  }

  /* ------------------------------------------------------------------ */
  /* 多选                                                                */
  /* ------------------------------------------------------------------ */

  function multiPanel(store, ids) {
    var total = ids.reduce(function (sum, id) {
      return sum + store.subtreeIds(id).length;
    }, 0);

    return [
      TL.h('h2', { class: 'panel-title' }, '已选 ' + ids.length + ' 个节点'),
      TL.h('p', { class: 'panel-hint' },
        '连同下级节点共 ' + total + ' 个。Ctrl+点击 加选，Shift+点击 范围选择。'),
      field('统一标记色', swatchRow('', TL.branchColor(0), function (value) {
        var n = store.setColorForNodes(ids, value);
        TL.ui.toast(n ? '已改 ' + n + ' 个节点的标记色' : '颜色没有变化');
      })),
      TL.h('div', { class: 'panel-section' }, [
        TL.h('span', { class: 'field-label' }, '批量操作'),
        TL.h('div', { class: 'panel-actions' }, [
          TL.h('button', {
            class: 'btn btn-small',
            type: 'button',
            onclick: function () { TL.actions.copy(); }
          }, '复制'),
          TL.h('button', {
            class: 'btn btn-small',
            type: 'button',
            onclick: function () { TL.actions.cut(); }
          }, '剪切'),
          TL.h('button', {
            class: 'btn btn-small',
            type: 'button',
            onclick: function () { TL.actions.duplicate(); }
          }, '原地复制'),
          TL.h('button', {
            class: 'btn btn-small btn-danger',
            type: 'button',
            onclick: function () { TL.actions.remove(); }
          }, '删除这 ' + ids.length + ' 个')
        ])
      ]),
      TL.h('p', { class: 'panel-hint' }, '把选中的节点拖到别的位置，可以整批移动。')
    ];
  }

  /* ------------------------------------------------------------------ */
  /* 时间轴                                                              */
  /* ------------------------------------------------------------------ */

  function axisPanel(store, axisId) {
    var found = store.findAxis(axisId);
    if (!found) return projectPanel(store);
    var axis = found.axis;

    return [
      TL.h('h2', { class: 'panel-title' }, '时间轴'),
      field('名称', textInput(axis.title, '时间轴名称', function (value) {
        store.setAxisTitle(axisId, value);
      }, 'axis-title')),
      TL.h('p', { class: 'panel-hint' },
        axis.nodes.length + ' 个顶层节点 · 所在页面：' + found.page.title),
      TL.h('div', { class: 'panel-section' }, [
        TL.h('button', {
          class: 'btn btn-small',
          type: 'button',
          onclick: function () { store.addNodeToAxis(axisId); }
        }, '＋ 在末尾新增节点')
      ]),
      TL.h('div', { class: 'panel-footer' }, [
        TL.h('button', {
          class: 'btn btn-small',
          type: 'button',
          disabled: found.index === 0,
          onclick: function () { store.moveAxis(axisId, found.index - 1); }
        }, '上移'),
        TL.h('button', {
          class: 'btn btn-small',
          type: 'button',
          disabled: found.index === found.page.axes.length - 1,
          onclick: function () { store.moveAxis(axisId, found.index + 1); }
        }, '下移'),
        TL.h('button', {
          class: 'btn btn-small btn-danger',
          type: 'button',
          disabled: found.page.axes.length <= 1,
          title: found.page.axes.length <= 1 ? '每个页面至少保留一条时间轴' : '',
          onclick: function () {
            var count = axis.nodes.reduce(function (sum, nid) {
              return sum + store.subtreeIds(nid).length;
            }, 0);
            // 删轴是不可逆的大动作（撤销栈满后会真的找不回来），先问一句
            TL.ui.confirm('删除时间轴「' + axis.title + '」' +
              (count ? '及其 ' + count + ' 个节点' : '') + '？按 Ctrl+Z 可以撤销。', {
              title: '删除时间轴', okLabel: '删除', danger: true
            }).then(function (ok) {
              if (!ok) return;
              store.deleteAxis(axisId);
              TL.ui.toast('已删除时间轴及 ' + count + ' 个节点', {
                action: { label: '撤销', onClick: function () { TL.actions.undo(); } }
              });
            });
          }
        }, '删除时间轴')
      ])
    ];
  }

  /* ------------------------------------------------------------------ */
  /* 项目                                                                */
  /* ------------------------------------------------------------------ */

  function assetSummary(store) {
    var project = store.project;
    var ids = Object.keys(project.assets);
    var embedded = ids.filter(function (id) { return project.assets[id].mode === 'embed'; });
    var pathOnly = ids.filter(function (id) { return project.assets[id].mode === 'path'; });
    var missing = TL.assets.missing(project);
    var linkedPath = pathOnly.filter(function (id) { return TL.assets.has(id); });

    return TL.h('div', { class: 'panel-section' }, [
      TL.h('div', { class: 'panel-section-head' }, [
        TL.h('span', { class: 'field-label' }, '素材（' + ids.length + '）')
      ]),
      TL.h('p', { class: 'panel-hint' },
        '嵌入 ' + embedded.length + ' 个，约 ' + TL.formatSize(TL.assets.embeddedSize(project)) +
        '；仅路径 ' + pathOnly.length + ' 个' +
        (missing.length ? '，其中 ' + missing.length + ' 个未关联' : '')),
      TL.h('div', { class: 'panel-actions' }, [
        missing.length ? TL.h('button', {
          class: 'btn btn-small',
          type: 'button',
          onclick: function () { TL.importer.relink(); }
        }, '重新关联缺失素材') : null,
        linkedPath.length ? TL.h('button', {
          class: 'btn btn-small',
          type: 'button',
          title: '把本次会话里已关联的路径素材写进项目包',
          onclick: function () {
            var n = store.embedPathAssets(linkedPath);
            TL.ui.toast('已把 ' + n + ' 个素材改为嵌入项目');
          }
        }, '把 ' + linkedPath.length + ' 个路径素材嵌入项目') : null
      ])
    ]);
  }

  function projectPanel(store) {
    var page = store.activePage();
    return [
      TL.h('h2', { class: 'panel-title' }, '项目'),
      field('项目名', textInput(store.project.meta.title, '未命名项目', function (value) {
        store.setProjectTitle(value);
      }, 'project-title')),
      field('当前页面', textInput(page.title, '页面名称', function (value) {
        store.setPageTitle(page.id, value);
      }, 'page-title')),
      TL.h('p', { class: 'panel-hint' },
        '共 ' + store.project.pages.length + ' 页、' + store.nodeCount() + ' 个节点。' +
        '在左侧选中节点或时间轴，可在这里编辑它的内容。右键节点有更多操作。'),
      assetSummary(store),
      TL.h('div', { class: 'panel-footer' }, [
        TL.h('button', {
          class: 'btn btn-small',
          type: 'button',
          onclick: function () { store.addPage(); }
        }, '＋ 新页面'),
        TL.h('button', {
          class: 'btn btn-small btn-danger',
          type: 'button',
          disabled: store.project.pages.length <= 1,
          title: store.project.pages.length <= 1 ? '至少保留一个页面' : '',
          onclick: function () {
            TL.ui.confirm('删除页面「' + page.title + '」及其全部时间轴和节点？按 Ctrl+Z 可以撤销。', {
              title: '删除页面', okLabel: '删除', danger: true
            }).then(function (ok) {
              if (ok) store.deletePage(page.id);
            });
          }
        }, '删除当前页面')
      ])
    ];
  }

  /* ------------------------------------------------------------------ */

  function render(store, container) {
    var selection = store.selection;
    var ids = selection.nodeIds.filter(function (id) { return !!store.project.nodes[id]; });
    var parts;
    if (ids.length > 1) {
      parts = multiPanel(store, ids);
    } else if (selection.nodeId && store.findNode(selection.nodeId)) {
      parts = nodePanel(store, store.findNode(selection.nodeId));
    } else if (selection.axisId && store.findAxis(selection.axisId)) {
      parts = axisPanel(store, selection.axisId);
    } else {
      parts = projectPanel(store);
    }
    TL.clear(container);
    container.appendChild(TL.h('div', { class: 'panel-inner' }, parts));
  }

  TL.panel = { render: render };
})(window);
