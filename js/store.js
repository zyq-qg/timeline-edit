/* 项目数据、撤销栈与序列化。
 * 这是唯一的数据源：所有修改都通过 commit() 进行，
 * 每次结构性修改前压入一份快照（不含素材二进制），撤销时整体换回。
 * 本文件不依赖 DOM，可在 Node 中直接加载做单元测试。
 *
 * 数据模型（version 2）：
 *   项目 → 页面 → 时间轴 → 节点序列 → 节点树
 *   节点的媒体（图片 / 视频 / 音频）统一放在 media 里。
 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var LINK_TYPES = ['web', 'node', 'axis', 'file'];

  /* ------------------------------------------------------------------ */
  /* 空项目                                                              */
  /* ------------------------------------------------------------------ */

  function emptyProject() {
    var pageId = TL.uid('pg');
    var axisId = TL.uid('ax');
    var now = new Date().toISOString();
    return {
      format: TL.FORMAT,
      version: TL.VERSION,
      meta: { title: '未命名项目', createdAt: now, updatedAt: now },
      settings: { view: 'vertical', activePage: pageId, connector: TL.DEFAULT_CONNECTOR },
      assets: {},
      pages: [
        {
          id: pageId,
          title: '页面一',
          axes: [{ id: axisId, title: '主时间轴', nodes: [] }],
          // 未归类节点：在画布空白处粘贴出来、还没放进任何时间轴的那些。
          // 单独存一份，画布上用一个独立区域显示，不会像以前那样「保留但不显示」。
          unfiled: []
        }
      ],
      nodes: {}
    };
  }

  /* ------------------------------------------------------------------ */
  /* 校验与规范化                                                        */
  /* ------------------------------------------------------------------ */

  function fail(message) {
    throw new Error(message);
  }

  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function normalizeLink(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (LINK_TYPES.indexOf(raw.type) < 0) return null;
    if (typeof raw.target !== 'string' || !raw.target) return null;
    return {
      type: raw.type,
      target: raw.target,
      label: typeof raw.label === 'string' ? raw.label : ''
    };
  }

  function normalizeNode(id, raw, assets) {
    if (!raw || typeof raw !== 'object') fail('节点「' + id + '」的数据无效');
    // version 1 的图片字段叫 images，version 2 统一成 media
    var rawMedia = asArray(raw.media).length ? raw.media : asArray(raw.images);
    return {
      id: id,
      title: typeof raw.title === 'string' ? raw.title : '',
      body: typeof raw.body === 'string' ? raw.body : '',
      time: typeof raw.time === 'string' ? raw.time : '',
      color: typeof raw.color === 'string' ? raw.color : '',
      media: rawMedia.filter(function (item) {
        return item && typeof item.asset === 'string' && assets[item.asset];
      }).map(function (item) {
        return {
          asset: item.asset,
          caption: typeof item.caption === 'string' ? item.caption : ''
        };
      }),
      links: asArray(raw.links).map(normalizeLink).filter(Boolean),
      children: asArray(raw.children).filter(function (cid) {
        return typeof cid === 'string';
      }),
      collapsed: raw.collapsed === true
    };
  }

  function axisExists(project, axisId) {
    return project.pages.some(function (page) {
      return page.axes.some(function (axis) { return axis.id === axisId; });
    });
  }

  /** 校验并修复一份外来数据；返回 {project, warnings}。结构性问题直接抛错。 */
  function normalize(raw) {
    if (!raw || typeof raw !== 'object') fail('项目文件内容为空或不是有效的 JSON');
    if (raw.format !== TL.FORMAT) {
      fail('这不是时间轴编辑工具的项目文件（format 字段为 ' + JSON.stringify(raw.format) + '）');
    }
    var version = Number(raw.version);
    if (!isFinite(version) || version < 1) fail('项目文件缺少有效的版本号');
    if (version > TL.VERSION) {
      fail('该项目由更新版本的工具创建（文件版本 ' + version +
        '，当前程序支持到 ' + TL.VERSION + '），请升级工具后再打开');
    }

    var warnings = [];
    var project = emptyProject();

    project.meta.title = (raw.meta && typeof raw.meta.title === 'string') ? raw.meta.title : '未命名项目';
    project.meta.createdAt = (raw.meta && raw.meta.createdAt) || project.meta.createdAt;
    project.meta.updatedAt = (raw.meta && raw.meta.updatedAt) || project.meta.updatedAt;

    // 素材
    project.assets = {};
    var rawAssets = (raw.assets && typeof raw.assets === 'object') ? raw.assets : {};
    Object.keys(rawAssets).forEach(function (id) {
      var a = rawAssets[id];
      if (!a || typeof a !== 'object') return;
      var name = typeof a.name === 'string' ? a.name : id;
      var mode = a.mode === 'path' ? 'path' : 'embed';
      var file = typeof a.file === 'string' ? a.file : '';
      // 第 1 版的文件没有 file 字段。mode 兜底成 embed 时 file 也必须补出来，
      // 否则打包会写出一个空名字的 zip 条目，图片再也取不回来。
      if (mode === 'embed' && !file) {
        file = 'assets/' + id + '.' + (TL.ext(name) || 'bin');
      }
      project.assets[id] = {
        name: name,
        mime: typeof a.mime === 'string' ? a.mime : TL.guessMime(a.name),
        mode: mode,
        path: typeof a.path === 'string' ? a.path : '',
        file: file
      };
    });

    // 旧版本文件里的子时间轴：把里面的节点并回所属节点的子节点里
    var rawSubAxes = (raw.subAxes && typeof raw.subAxes === 'object') ? raw.subAxes : {};
    var subAxisIds = Object.keys(rawSubAxes);

    // 节点表
    project.nodes = {};
    var rawNodes = (raw.nodes && typeof raw.nodes === 'object') ? raw.nodes : {};
    Object.keys(rawNodes).forEach(function (id) {
      project.nodes[id] = normalizeNode(id, rawNodes[id], project.assets);
    });

    // 节点上若挂着子时间轴，把它的顶层节点并回 children
    var restored = 0;
    var dangling = 0;
    Object.keys(rawNodes).forEach(function (id) {
      var source = rawNodes[id];
      var axisId = source && typeof source.subAxis === 'string' ? source.subAxis : '';
      if (!axisId) return;
      var axis = rawSubAxes[axisId];
      if (axis && Array.isArray(axis.nodes)) {
        var node = project.nodes[id];
        axis.nodes.forEach(function (nid) {
          if (typeof nid === 'string' && project.nodes[nid] &&
              node.children.indexOf(nid) < 0) {
            node.children.push(nid);
          }
        });
        restored++;
      } else {
        dangling++;
      }
    });
    if (subAxisIds.length || dangling) {
      warnings.push('子时间轴功能已移除：' +
        (subAxisIds.length ? '有 ' + subAxisIds.length + ' 条子时间轴' +
          (restored ? '，其中 ' + restored + ' 条的内容已并回所属节点' : '，内容已丢弃') : '') +
        (dangling ? (subAxisIds.length ? '；另有 ' : '有 ') + dangling +
          ' 个节点引用了找不到的子时间轴，已忽略' : ''));
    }

    // 页面与轴
    var seenPages = {};
    var seenAxes = {};
    project.pages = asArray(raw.pages).filter(function (p) {
      return p && typeof p === 'object';
    }).map(function (p, i) {
      var pageId = typeof p.id === 'string' && p.id ? p.id : TL.uid('pg');
      // 重复的页面 ID 会让 findPage 永远只返回第一个，第二页从此无法访问
      if (seenPages[pageId]) fail('页面 ID 重复：' + pageId);
      seenPages[pageId] = true;
      var axes = asArray(p.axes).filter(function (a) {
        return a && typeof a === 'object';
      }).map(function (a, j) {
        var axisId = typeof a.id === 'string' && a.id ? a.id : TL.uid('ax');
        if (seenAxes[axisId]) fail('时间轴 ID 重复：' + axisId);
        seenAxes[axisId] = true;
        return {
          id: axisId,
          title: typeof a.title === 'string' ? a.title : (j === 0 ? '主时间轴' : '时间轴 ' + (j + 1)),
          nodes: asArray(a.nodes).filter(function (nid) {
            return typeof nid === 'string' && project.nodes[nid];
          })
        };
      });
      if (!axes.length) {
        axes.push({ id: TL.uid('ax'), title: '主时间轴', nodes: [] });
      }
      return {
        id: pageId,
        title: typeof p.title === 'string' ? p.title : '页面' + TL.cnNum(i + 1),
        axes: axes,
        // 第 3 版新增。旧文件没有这个字段，读入时补空数组。
        unfiled: asArray(p.unfiled).filter(function (nid) {
          return typeof nid === 'string' && project.nodes[nid];
        })
      };
    });

    if (!project.pages.length) {
      warnings.push('项目里没有任何页面，已自动补一个空页面');
      project.pages = emptyProject().pages;
    }

    // 链接：目标必须存在，指向自己的链接丢弃
    var droppedLinks = 0;
    Object.keys(project.nodes).forEach(function (id) {
      var node = project.nodes[id];
      node.links = node.links.filter(function (link) {
        var ok = true;
        if (link.type === 'node') ok = link.target !== id && !!project.nodes[link.target];
        else if (link.type === 'axis') ok = axisExists(project, link.target);
        if (!ok) droppedLinks++;
        return ok;
      });
    });
    if (droppedLinks) warnings.push('有 ' + droppedLinks + ' 个链接指向不存在的目标，已丢弃');

    // 结构检查：每个节点只能出现一次，且不能成环。
    // 用显式栈：导入的文件可能有几千层深，递归会爆栈。
    var visited = {};
    function walkList(rootList) {
      var stack = rootList.slice();
      while (stack.length) {
        var id = stack.pop();
        if (visited[id]) fail('节点结构已损坏：节点「' + id + '」被重复引用或形成了环');
        visited[id] = true;
        var node = project.nodes[id];
        if (!node) fail('节点结构已损坏：找不到节点「' + id + '」');
        for (var i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
      }
    }
    project.pages.forEach(function (page) {
      page.axes.forEach(function (axis) { walkList(axis.nodes); });
      walkList(page.unfiled || []);
    });

    var orphans = Object.keys(project.nodes).filter(function (id) { return !visited[id]; });
    if (orphans.length) {
      // 以前这些节点「保留但不显示」，等于悄悄丢数据。
      // 现在收进当前页的「未归类」区，画布上能看到，用户自己决定挪到哪条轴。
      var target = project.pages[0];
      orphans.forEach(function (id) {
        if (target.unfiled.indexOf(id) < 0) target.unfiled.push(id);
      });
      warnings.push('有 ' + orphans.length + ' 个节点不在任何时间轴上，已放进「' +
        target.title + '」的未归类区');
    }

    // 设置
    var settings = (raw.settings && typeof raw.settings === 'object') ? raw.settings : {};
    project.settings.view = settings.view === 'horizontal' ? 'horizontal' : 'vertical';
    project.settings.connector = TL.connectorStyle(settings.connector);
    var active = settings.activePage;
    var hasActive = project.pages.some(function (p) { return p.id === active; });
    project.settings.activePage = hasActive ? active : project.pages[0].id;

    return { project: project, warnings: warnings };
  }

  /* ------------------------------------------------------------------ */
  /* Store                                                               */
  /* ------------------------------------------------------------------ */

  function createStore() {
    var project = emptyProject();
    var selection = { nodeId: null, nodeIds: [], axisId: null };
    var clipboard = null;   // {nodes, roots, assets}
    var undoStack = [];
    var redoStack = [];
    var lastCoalesceKey = null;
    var lastCoalesceTime = 0;
    var savedFingerprint = fingerprint(project);
    // 保存点落在撤销栈的哪个快照上（null 表示当前状态就是保存点）。
    // 淘汰旧快照时要绕开它，否则用户保存后按很多次撤销就回不到刚存下的样子。
    var savedStackIndex = null;
    // 上次主动保存的时刻（ISO 字符串）；从未保存过时为空串
    var lastSavedAt = '';
    // 上次主动保存的方式：'file' 存成 zip / 'draft' 存为草稿 / '' 没有保存过
    var lastSavedKind = '';
    /* 批处理：batch() 里连续做的一堆修改压成一步撤销 */
    var batchDepth = 0;
    var batchLabel = '';
    var listeners = [];

    function fingerprint(p) {
      return JSON.stringify(p);
    }

    function emit(info) {
      var payload = {
        label: info.label || '',
        origin: info.origin || 'action',
        nodeId: info.nodeId || null,
        field: info.field || null,
        transient: info.transient === true,
        canUndo: undoStack.length > 0,
        canRedo: redoStack.length > 0,
        dirty: isDirty(),
        // 栈顶那一步的说明，用来把按钮 title 写成「撤销「修改标题」（Ctrl+Z）」
        undoLabel: undoStack.length ? (undoStack[undoStack.length - 1].label || '') : '',
        redoLabel: redoStack.length ? (redoStack[redoStack.length - 1].label || '') : ''
      };
      listeners.forEach(function (fn) {
        try { fn(payload); } catch (err) { console.error(err); }
      });
    }

    function isDirty() {
      return fingerprint(project) !== savedFingerprint;
    }

    /**
     * 所有修改的唯一入口。mutate(project) 里做实际改动。
     *
     * opts：
     *   coalesce  合并键，同一键的连续输入在 500ms 内算一步
     *   origin    给界面看，决定这次重绘走哪条路（'panel' 时面板不重建）
     *   nodeId    这次改动主要影响的节点，界面可以只重建那一张卡片
     *   transient 为真时不进撤销栈——用于「只是看一眼」的操作，
     *             如切视图、换连接线样式、切页、折叠展开
     */
    function commit(label, mutate, opts) {
      opts = opts || {};
      var now = Date.now();
      var coalesce = opts.coalesce || null;
      var transient = opts.transient === true;
      var merged = !transient && coalesce !== null &&
        coalesce === lastCoalesceKey &&
        now - lastCoalesceTime < TL.COALESCE_MS &&
        undoStack.length > 0;

      /* 批处理中：整批只压一次快照，批内的多次 commit 都算那一步。
         用于「粘贴大纲」这类一次动作里要建几十个节点的情况——
         否则撤销一次只退一个节点，得按几十次才能退回去。 */
      if (batchDepth > 0) {
        mutate(project);
        project.meta.updatedAt = new Date().toISOString();
        pruneSelection();
        if (!batchLabel) batchLabel = label;
        return;
      }

      if (!merged && !transient) {
        undoStack.push({
          label: label,
          project: TL.clone(project),
          selection: TL.clone(selection)
        });
        // savedStackIndex 为 null 表示「当前状态就是保存点」。
        // 刚压进去的这份快照正是当前状态，所以保存点落到栈尾；
        // 若保存点早已在栈里，压栈不会改变它的下标，别去动它。
        if (savedStackIndex === null) savedStackIndex = undoStack.length - 1;

        if (undoStack.length > TL.UNDO_LIMIT) {
          // 淘汰最旧的一条，但要保住保存点：它若在栈底，就改删第二条。
          var dropAt = (savedStackIndex === 0) ? 1 : 0;
          undoStack.splice(dropAt, 1);
          if (savedStackIndex !== null && dropAt === 0) savedStackIndex--;
        }
      }
      lastCoalesceKey = coalesce;
      lastCoalesceTime = now;
      // 视图类操作不该清掉重做栈：用户刚撤销完，切一下视图，重做不该消失
      if (!transient) redoStack.length = 0;

      mutate(project);
      project.meta.updatedAt = new Date().toISOString();
      pruneSelection();
      emit({
        label: label,
        origin: opts.origin || 'action',
        nodeId: opts.nodeId || null,
        field: opts.field || null,
        transient: transient
      });
    }

    /** 丢掉已经不存在的选中项 */
    function pruneSelection() {
      selection.nodeIds = selection.nodeIds.filter(function (id) { return !!project.nodes[id]; });
      if (selection.nodeId && !project.nodes[selection.nodeId]) selection.nodeId = null;
      if (selection.nodeId && selection.nodeIds.indexOf(selection.nodeId) < 0) {
        selection.nodeIds = selection.nodeId ? [selection.nodeId] : [];
      }
      if (selection.axisId && !findAxis(selection.axisId)) selection.axisId = null;
    }

    /**
     * 把 fn 里做的所有修改合并成一步撤销。
     *
     * 用于「一次动作要建几十个节点」的场景（粘贴大纲、批量导入）。
     * 进入时先压一份快照，批内所有 commit 都不再压栈，退出时按整批的
     * 说明重绘一次。这样撤销一次就把整批退干净。
     *
     * 支持嵌套：内层不会重复压快照。
     */
    function batch(label, fn) {
      if (batchDepth === 0) {
        batchLabel = label || '批量修改';
        undoStack.push({
          label: batchLabel,
          project: TL.clone(project),
          selection: TL.clone(selection)
        });
        if (savedStackIndex === null) savedStackIndex = undoStack.length - 1;
        if (undoStack.length > TL.UNDO_LIMIT) {
          var dropAt = (savedStackIndex === 0) ? 1 : 0;
          undoStack.splice(dropAt, 1);
          if (savedStackIndex !== null && dropAt === 0) savedStackIndex--;
        }
        redoStack.length = 0;
        lastCoalesceKey = null;
      }
      batchDepth++;
      var result;
      try {
        result = fn();
      } finally {
        batchDepth--;
        if (batchDepth === 0) {
          var finalLabel = batchLabel;
          batchLabel = '';
          emit({ label: finalLabel, origin: 'action' });
        }
      }
      return result;
    }

    /* ---------------- 查询 ---------------- */

    function findPage(pageId) {
      for (var i = 0; i < project.pages.length; i++) {
        if (project.pages[i].id === pageId) return project.pages[i];
      }
      return null;
    }

    /** 找一条时间轴：{page, axis, index}，找不到返回 null */
    function findAxis(axisId) {
      for (var i = 0; i < project.pages.length; i++) {
        var axes = project.pages[i].axes;
        for (var j = 0; j < axes.length; j++) {
          if (axes[j].id === axisId) {
            return { page: project.pages[i], axis: axes[j], index: j };
          }
        }
      }
      return null;
    }

    function findNode(nodeId) {
      return (nodeId && project.nodes[nodeId]) || null;
    }

    /**
     * 节点所在的容器：{list, index, parentId, axisId, pageId, unfiled}
     * 轴的顶层节点 parentId 为 null；未归类区的节点 unfiled 为 true、axisId 为 null。
     */
    function locate(nodeId) {
      var pages = project.pages;
      for (var p = 0; p < pages.length; p++) {
        var axes = pages[p].axes;
        for (var a = 0; a < axes.length; a++) {
          var found = locateInList(axes[a].nodes, nodeId, null, axes[a].id);
          if (found) return found;
        }
        // 未归类区：不属于任何时间轴，但仍然是一个真实的容器，
        // 能选中、能编辑、能拖进某条轴
        var list = pages[p].unfiled || [];
        for (var i = 0; i < list.length; i++) {
          if (list[i] === nodeId) {
            return { list: list, index: i, parentId: null, axisId: null,
                     pageId: pages[p].id, unfiled: true };
          }
        }
      }
      return null;
    }

    function locateInList(list, nodeId, parentId, axisId) {
      for (var i = 0; i < list.length; i++) {
        if (list[i] === nodeId) {
          return { list: list, index: i, parentId: parentId, axisId: axisId };
        }
        var node = project.nodes[list[i]];
        if (!node) continue;
        var found = locateInList(node.children, nodeId, list[i], axisId);
        if (found) return found;
      }
      return null;
    }

    /**
     * containerId 可以是轴 ID（顶层）、节点 ID（成为其子节点），
     * 或页面的未归类区标识 `unfiled:<pageId>`。
     */
    function containerList(containerId) {
      if (typeof containerId === 'string' && containerId.indexOf('unfiled:') === 0) {
        var page = findPage(containerId.slice('unfiled:'.length));
        return page ? page.unfiled : null;
      }
      var axis = findAxis(containerId);
      if (axis) return axis.axis.nodes;
      var node = findNode(containerId);
      return node ? node.children : null;
    }

    /** 页面的未归类区容器标识 */
    function unfiledId(pageId) {
      return 'unfiled:' + pageId;
    }

    /** 把一个节点放进当前页的未归类区（画布空白处粘贴时用） */
    function addUnfiled(pageId) {
      var page = findPage(pageId || project.settings.activePage);
      if (!page) return null;
      var node = newNode();
      commit('新增节点', function () {
        page.unfiled.push(node.id);
        project.nodes[node.id] = node;
        selection.nodeId = node.id;
        selection.nodeIds = [node.id];
        selection.axisId = null;
      }, { nodeId: node.id });
      announceNewNode(node.id);
      return node.id;
    }

    /** nodeId 是否在 ancestorId 的子树里（含自身） */
    function isInside(nodeId, ancestorId) {
      if (nodeId === ancestorId) return true;
      var ancestor = project.nodes[ancestorId];
      if (!ancestor) return false;
      return ancestor.children.some(function (cid) { return isInside(nodeId, cid); });
    }

    /**
     * 节点及其整棵子树。
     * 用显式栈而不是递归：导入的文件可以有几千层深，
     * 递归会直接爆栈（RangeError）。
     */
    function subtreeIds(nodeId) {
      var out = [];
      var stack = [nodeId];
      var guard = 0;
      var limit = 200000;   // 防呆：万一数据成环也不至于死循环
      while (stack.length && guard++ < limit) {
        var id = stack.pop();
        out.push(id);
        var node = project.nodes[id];
        if (!node) continue;
        // 倒序压栈，保证子节点按原顺序展开
        for (var i = node.children.length - 1; i >= 0; i--) {
          stack.push(node.children[i]);
        }
      }
      return out;
    }

    /** 按页面里的显示顺序给节点编号，用来排序和做范围选择 */
    function docOrder(nodeId) {
      var counter = 0;
      var result = -1;
      // 显式栈的深度优先遍历，顺序与递归版一致
      function walkList(rootList) {
        var stack = [{ list: rootList, index: 0 }];
        while (stack.length && result < 0) {
          var frame = stack[stack.length - 1];
          if (frame.index >= frame.list.length) {
            stack.pop();
            continue;
          }
          var id = frame.list[frame.index++];
          if (id === nodeId) { result = counter; return; }
          counter++;
          var node = project.nodes[id];
          if (!node || !node.children.length) continue;
          stack.push({ list: node.children, index: 0 });
        }
      }
      project.pages.forEach(function (page) {
        page.axes.forEach(function (axis) { walkList(axis.nodes); });
        walkList(page.unfiled || []);
      });
      return result < 0 ? Number.MAX_SAFE_INTEGER : result;
    }

    /** 当前页面按显示顺序排好的节点 ID */
    function pageOrder(pageId) {
      var page = findPage(pageId || project.settings.activePage) || activePage();
      var out = [];
      // 同样改成显式栈：顺序与递归的先序遍历一致
      function walkList(rootList) {
        var stack = [{ list: rootList, index: 0 }];
        while (stack.length) {
          var frame = stack[stack.length - 1];
          if (frame.index >= frame.list.length) {
            stack.pop();
            continue;
          }
          var id = frame.list[frame.index++];
          out.push(id);
          var node = project.nodes[id];
          if (!node || !node.children.length) continue;
          stack.push({ list: node.children, index: 0 });
        }
      }
      page.axes.forEach(function (axis) { walkList(axis.nodes); });
      // 未归类区的节点排在最后：它们在画布上也是画在最下面
      walkList(page.unfiled || []);
      return out;
    }

    function activePage() {
      return findPage(project.settings.activePage) || project.pages[0];
    }

    function nodeCount() {
      return Object.keys(project.nodes).length;
    }

    function assetUsage(assetId) {
      var count = 0;
      Object.keys(project.nodes).forEach(function (id) {
        project.nodes[id].media.forEach(function (item) {
          if (item.asset === assetId) count++;
        });
      });
      return count;
    }

    function selectedIds() {
      return selection.nodeIds.slice();
    }

    /* ---------------- 节点操作 ---------------- */

    function newNode() {
      return {
        id: TL.uid('nd'),
        title: '',
        body: '',
        time: '',
        color: '',
        media: [],
        links: [],
        children: [],
        collapsed: false
      };
    }

    function insertNode(node, list, index) {
      list.splice(index, 0, node.id);
      project.nodes[node.id] = node;
      selection.nodeId = node.id;
      selection.nodeIds = [node.id];
      selection.axisId = null;
    }

    /**
     * 新增节点后把它的位置报到界面，让画布滚过去。
     * 不这样做的话，在长轴末尾新增的节点会落在视口外，用户看不到自己刚建的东西。
     * 用 setTimeout(0) 是因为 commit 内部的 emit 已经触发了重绘，
     * 这里要等 DOM 建好之后再发，否则监听器还查不到那张卡片。
     */
    function announceNewNode(nodeId) {
      setTimeout(function () {
        TL.bus.emit('focus-node', { nodeId: nodeId });
      }, 0);
    }

    /** 在 refId 之后插入同级节点 */
    function addSibling(refId) {
      var loc = locate(refId);
      if (!loc) return null;
      var node = newNode();
      commit('新增节点', function () {
        insertNode(node, loc.list, loc.index + 1);
        if (loc.parentId) project.nodes[loc.parentId].collapsed = false;
      });
      announceNewNode(node.id);
      return node.id;
    }

    /** 在 refId 之前插入同级节点 */
    function addSiblingBefore(refId) {
      var loc = locate(refId);
      if (!loc) return null;
      var node = newNode();
      commit('新增节点', function () {
        insertNode(node, loc.list, loc.index);
        if (loc.parentId) project.nodes[loc.parentId].collapsed = false;
      });
      announceNewNode(node.id);
      return node.id;
    }

    /** 在轴末尾追加顶层节点 */
    function addNodeToAxis(axisId) {
      var found = findAxis(axisId);
      if (!found) return null;
      var node = newNode();
      commit('新增节点', function () {
        insertNode(node, found.axis.nodes, found.axis.nodes.length);
      });
      announceNewNode(node.id);
      return node.id;
    }

    /** 新增子节点 */
    function addChild(parentId) {
      var parent = findNode(parentId);
      if (!parent) return null;
      var node = newNode();
      commit('新增子节点', function () {
        insertNode(node, parent.children, parent.children.length);
        parent.collapsed = false;
      });
      announceNewNode(node.id);
      return node.id;
    }

    /** 去掉一批节点里被其他选中节点包含的后代，只留最外层 */
    function topmost(ids) {
      return ids.filter(function (id) {
        return !ids.some(function (other) {
          return other !== id && isInside(id, other);
        });
      });
    }

    /**
     * 清掉指向已删除目标的链接。
     * 删节点、删时间轴、删页面三条路径共用，否则悬空链接会一直留到下次打开才暴露。
     * removedNodes / removedAxes 都是 ID 数组。
     */
    function pruneLinks(removedNodes, removedAxes) {
      var nodes = removedNodes || [];
      var axes = removedAxes || [];
      if (!nodes.length && !axes.length) return;
      Object.keys(project.nodes).forEach(function (id) {
        project.nodes[id].links = project.nodes[id].links.filter(function (link) {
          if (link.type === 'node') return nodes.indexOf(link.target) < 0;
          if (link.type === 'axis') return axes.indexOf(link.target) < 0;
          return true;
        });
      });
    }

    /** 删除节点及其整棵子树 */
    function deleteNodes(ids) {
      var tops = topmost(ids.filter(function (id) { return !!project.nodes[id]; }));
      if (!tops.length) return 0;
      var removed = [];
      tops.forEach(function (id) {
        removed = removed.concat(subtreeIds(id));
      });
      // 节点 ID 与它所在的位置配对，避免之后再去找
      var entries = tops.map(function (id) {
        return { id: id, loc: locate(id) };
      }).filter(function (entry) { return !!entry.loc; });

      // 单数时说「删除节点」，复数时说「删除 N 个节点」——
      // 别写成 '删除 ' + '节点'，那会拼出一个多余的空格，显示在撤销提示里
      commit(tops.length > 1 ? '删除 ' + tops.length + ' 个节点' : '删除节点', function () {
        entries.forEach(function (entry) {
          var at = entry.loc.list.indexOf(entry.id);
          if (at >= 0) entry.loc.list.splice(at, 1);
        });
        removed.forEach(function (id) { delete project.nodes[id]; });
        // 指向被删目标的链接一并清掉
        pruneLinks(removed, null);
        selection.nodeIds = selection.nodeIds.filter(function (id) {
          return removed.indexOf(id) < 0;
        });
        selection.nodeId = selection.nodeIds.length ? selection.nodeIds[0] : null;
      });
      return removed.length;
    }

    function deleteNode(nodeId) {
      return deleteNodes([nodeId]) > 0;
    }

    /** containerId 能不能容纳这批节点（不能拖进自己的子树） */
    function canContain(containerId, ids) {
      if (!containerList(containerId)) return false;
      return ids.every(function (id) {
        return !(project.nodes[containerId] && isInside(containerId, id));
      });
    }

    /**
     * 批量移动节点。containerId 为轴 ID 或父节点 ID，index 为插入位置。
     * 只移动最外层的节点，相对顺序保持不变。返回是否真的动了。
     */
    function moveNodes(ids, containerId, index) {
      var tops = topmost(ids.filter(function (id) { return !!project.nodes[id]; }));
      var target = containerList(containerId);
      if (!tops.length || !target || !canContain(containerId, tops)) return false;

      tops.sort(function (a, b) { return docOrder(a) - docOrder(b); });

      // 插入点之前本来就在目标列表里的节点，摘掉后插入点要往前挪
      var to = Math.max(0, Math.min(index, target.length));
      tops.forEach(function (id) {
        var at = target.indexOf(id);
        if (at >= 0 && at < to) to -= 1;
      });

      var remaining = target.filter(function (id) { return tops.indexOf(id) < 0; });
      var finalList = remaining.slice(0, to).concat(tops, remaining.slice(to));

      // 结果和原来一样就不动了，也不压撤销栈
      var unchanged = finalList.length === target.length &&
        finalList.every(function (id, i) { return id === target[i]; });
      if (unchanged) return false;

      var entries = tops.map(function (id) {
        return { id: id, loc: locate(id) };
      }).filter(function (entry) { return !!entry.loc; });

      commit('移动节点', function () {
        entries.forEach(function (entry) {
          var at = entry.loc.list.indexOf(entry.id);
          if (at >= 0) entry.loc.list.splice(at, 1);
        });
        target.length = 0;
        Array.prototype.push.apply(target, finalList);
        if (project.nodes[containerId]) project.nodes[containerId].collapsed = false;
        selection.nodeIds = tops.slice();
        selection.nodeId = tops[0];
        selection.axisId = null;
      });
      return true;
    }

    function moveNode(nodeId, containerId, index) {
      return moveNodes([nodeId], containerId, index);
    }

    function setField(nodeId, key, value, origin) {
      var node = findNode(nodeId);
      if (!node || node[key] === value) return;
      var label = {
        title: '修改标题', body: '修改正文', time: '修改时刻', color: '修改标记色'
      }[key] || '修改节点';
      commit(label, function () {
        project.nodes[nodeId][key] = value;
      }, { coalesce: key + ':' + nodeId, origin: origin || 'panel', nodeId: nodeId, field: key });
    }

    function toggleCollapse(nodeId) {
      var node = findNode(nodeId);
      if (!node || !node.children.length) return;
      commit(node.collapsed ? '展开节点' : '折叠节点', function () {
        project.nodes[nodeId].collapsed = !node.collapsed;
      }, { origin: 'view', transient: true });
    }

    /* ---------------- 媒体 ---------------- */

    function removeMedia(nodeId, index) {
      var node = findNode(nodeId);
      if (!node || !node.media[index]) return;
      var assetId = node.media[index].asset;
      commit('移除媒体', function () {
        project.nodes[nodeId].media.splice(index, 1);
        if (assetUsage(assetId) === 0) delete project.assets[assetId];
      });
    }

    function setMediaCaption(nodeId, index, caption) {
      var node = findNode(nodeId);
      if (!node || !node.media[index]) return;
      commit('修改媒体说明', function () {
        project.nodes[nodeId].media[index].caption = caption;
      }, { coalesce: 'caption:' + nodeId + ':' + index, origin: 'panel', nodeId: nodeId });
    }

    /* ---------------- 素材 ---------------- */

    /**
     * 登记一个素材并（可选）立刻挂到节点上。
     * 字节由 assets.js 提前按 info.id 缓存好，所以这里只管 JSON。
     * 返回 {id, overSize}；nodeId 为空时只登记不引用。
     */
    function addAsset(info, nodeId) {
      var id = info.id || TL.uid('as');
      // 同一份素材被第二次登记时沿用原记录，不要覆盖元数据。
      // 否则文件路径可能被换掉，而已经引用它的节点会指向错的文件。
      if (project.assets[id]) {
        var existing = project.assets[id];
        var alreadyOnNode = !!(nodeId && project.nodes[nodeId] &&
          project.nodes[nodeId].media.some(function (m) { return m.asset === id; }));
        if (!alreadyOnNode) {
          commit('引用已有素材', function () {
            if (nodeId && project.nodes[nodeId]) {
              project.nodes[nodeId].media.push({ asset: id, caption: '' });
            }
          });
        }
        return { id: id, overSize: (info.size || 0) > TL.MAX_EMBED_BYTES, reused: true };
      }
      var asset = {
        name: info.name,
        mime: info.mime,
        mode: info.mode === 'path' ? 'path' : 'embed',
        path: info.path || '',
        file: info.mode === 'path' ? '' : 'assets/' + id + '.' + (TL.ext(info.name) || 'bin')
      };
      var overSize = (info.size || 0) > TL.MAX_EMBED_BYTES;
      commit('添加' + (TL.mediaKind(asset.mime) === 'image' ? '图片' : '媒体'), function () {
        project.assets[id] = asset;
        if (nodeId && project.nodes[nodeId]) {
          project.nodes[nodeId].media.push({ asset: id, caption: '' });
        }
      });
      return { id: id, overSize: overSize };
    }

    /** 把指定的「只存路径」素材改成嵌入项目。ids 由调用方给出。 */
    function embedPathAssets(ids) {
      var targets = (ids || []).filter(function (id) {
        return project.assets[id] && project.assets[id].mode === 'path';
      });
      if (!targets.length) return 0;
      commit('把路径素材嵌入项目', function () {
        targets.forEach(function (id) {
          var asset = project.assets[id];
          asset.mode = 'embed';
          asset.file = 'assets/' + id + '.' + (TL.ext(asset.name) || 'bin');
        });
      });
      return targets.length;
    }

    /* ---------------- 链接 ---------------- */

    function linkIsValid(link, selfId) {
      if (!link || LINK_TYPES.indexOf(link.type) < 0) return false;
      if (typeof link.target !== 'string' || !link.target) return false;
      if (link.type === 'node') return link.target !== selfId && !!project.nodes[link.target];
      if (link.type === 'axis') return !!findAxis(link.target);
      return true;
    }

    function addLink(nodeId, link) {
      var node = findNode(nodeId);
      var clean = normalizeLink(link);
      if (!node || !linkIsValid(clean, nodeId)) return false;
      commit('添加链接', function () {
        project.nodes[nodeId].links.push(clean);
      });
      return true;
    }

    /**
     * 修改一条链接。opts = {origin, field}：
     *   origin 为 'panel' 时面板不重建，正在输入的那一行保持原样；
     *   field 用来区分同一行里不同控件的连续输入，各自合并成一步撤销。
     */
    function setLink(nodeId, index, link, opts) {
      opts = opts || {};
      var node = findNode(nodeId);
      var clean = normalizeLink(link);
      if (!node || !node.links[index] || !linkIsValid(clean, nodeId)) return false;
      if (JSON.stringify(node.links[index]) === JSON.stringify(clean)) return false;
      commit('修改链接', function () {
        project.nodes[nodeId].links[index] = clean;
      }, {
        coalesce: opts.field ? 'link:' + nodeId + ':' + index + ':' + opts.field : null,
        origin: opts.origin || 'action',
        nodeId: nodeId
      });
      return true;
    }

    function removeLink(nodeId, index) {
      var node = findNode(nodeId);
      if (!node || !node.links[index]) return;
      commit('移除链接', function () {
        project.nodes[nodeId].links.splice(index, 1);
      });
    }

    /* ---------------- 选择 ---------------- */

    /**
     * 选中。opts.additive 为真时切换该节点的选中状态（Ctrl+点击）；
     * opts.range 为真时选中从当前主选中项到该节点之间的所有节点（Shift+点击）。
     */
    function select(nodeId, axisId, opts) {
      opts = opts || {};
      if (nodeId && project.nodes[nodeId]) {
        if (opts.additive) {
          var at = selection.nodeIds.indexOf(nodeId);
          if (at >= 0) {
            selection.nodeIds.splice(at, 1);
            selection.nodeId = selection.nodeIds.length
              ? selection.nodeIds[selection.nodeIds.length - 1] : null;
          } else {
            selection.nodeIds.push(nodeId);
            selection.nodeId = nodeId;
          }
        } else if (opts.range && selection.nodeId && project.nodes[selection.nodeId]) {
          var order = pageOrder();
          var a = order.indexOf(selection.nodeId);
          var b = order.indexOf(nodeId);
          if (a >= 0 && b >= 0) {
            var from = Math.min(a, b);
            var to = Math.max(a, b);
            selection.nodeIds = order.slice(from, to + 1);
            selection.nodeId = nodeId;
          } else {
            selection.nodeIds = [nodeId];
            selection.nodeId = nodeId;
          }
        } else {
          selection.nodeIds = [nodeId];
          selection.nodeId = nodeId;
        }
        selection.axisId = null;
      } else {
        selection.nodeIds = [];
        selection.nodeId = null;
        selection.axisId = axisId || null;
      }
      emit({ label: '', origin: 'select' });
    }

    function selectAll() {
      selection.nodeIds = pageOrder();
      selection.nodeId = selection.nodeIds.length ? selection.nodeIds[0] : null;
      selection.axisId = null;
      emit({ label: '', origin: 'select' });
    }

    /* ---------------- 批量 ---------------- */

    function setColorForNodes(ids, color) {
      var targets = ids.filter(function (id) {
        return project.nodes[id] && project.nodes[id].color !== color;
      });
      if (!targets.length) return 0;
      commit('修改 ' + targets.length + ' 个节点的标记色', function () {
        targets.forEach(function (id) { project.nodes[id].color = color; });
      });
      return targets.length;
    }

    /* ---------------- 剪贴板 ---------------- */

    function collectAssetsOf(ids) {
      var used = {};
      ids.forEach(function (id) {
        var node = project.nodes[id];
        if (!node) return;
        node.media.forEach(function (item) { used[item.asset] = true; });
      });
      var out = {};
      Object.keys(used).forEach(function (id) {
        if (project.assets[id]) out[id] = TL.clone(project.assets[id]);
      });
      return out;
    }

    /** 复制一批节点（含子树）到内存剪贴板，返回最外层节点 ID */
    function copyNodes(ids) {
      var tops = topmost(ids.filter(function (id) { return !!project.nodes[id]; }));
      if (!tops.length) return [];
      var nodes = {};
      function walk(id) {
        var node = project.nodes[id];
        if (!node) return;
        nodes[id] = TL.clone(node);
        node.children.forEach(walk);
      }
      tops.forEach(walk);
      clipboard = {
        roots: tops.slice(),
        nodes: nodes,
        assets: collectAssetsOf(Object.keys(nodes))
      };
      return tops.slice();
    }

    function cutNodes(ids) {
      var tops = copyNodes(ids);
      if (tops.length) deleteNodes(tops);
      return tops;
    }

    /**
     * 粘贴到 target 之后（同级）或轴末尾。
     * target = {nodeId} | {axisId} | {nodeId, asChild}；返回 {ids, missingAssets}。
     * asChild 为真时把内容挂成该节点的子节点（粘贴增强用的语义）。
     */
    function paste(target) {
      if (!clipboard) return null;
      var list = null;
      var index = 0;
      var parentId = null;
      if (target && target.nodeId && target.asChild) {
        var parent = findNode(target.nodeId);
        if (!parent) return null;
        list = parent.children;
        index = list.length;
        parentId = target.nodeId;
      } else if (target && target.nodeId) {
        var loc = locate(target.nodeId);
        if (!loc) return null;
        list = loc.list;
        index = loc.index + 1;
        parentId = loc.parentId;
      } else if (target && target.axisId) {
        list = containerList(target.axisId);
        if (!list) return null;
        index = list.length;
      } else {
        return null;
      }

      var map = {};
      Object.keys(clipboard.nodes).forEach(function (oldId) { map[oldId] = TL.uid('nd'); });

      var clones = {};
      Object.keys(clipboard.nodes).forEach(function (oldId) {
        var copy = TL.clone(clipboard.nodes[oldId]);
        copy.id = map[oldId];
        copy.children = [];
        clones[copy.id] = copy;
      });

      var missingAssets = [];
      commit('粘贴 ' + clipboard.roots.length + ' 个节点', function () {
        // 素材记录：当前项目没有的，从剪贴板补回来
        Object.keys(clipboard.assets).forEach(function (id) {
          if (project.assets[id]) return;
          project.assets[id] = TL.clone(clipboard.assets[id]);
          missingAssets.push(id);
        });

        // 先把所有副本登记进节点表，再整理链接：
        // 指向副本内部的链接要等目标都在场之后才算有效。
        Object.keys(clipboard.nodes).forEach(function (oldId) {
          var src = clipboard.nodes[oldId];
          var copy = clones[map[oldId]];
          copy.children = src.children.filter(function (cid) { return !!map[cid]; })
            .map(function (cid) { return map[cid]; });
          // 指向被复制节点内部的目标跟着走，外部目标保持原样
          copy.links = src.links.map(function (link) {
            if (link.type === 'node' && map[link.target]) {
              return { type: 'node', target: map[link.target], label: link.label };
            }
            return link;
          });
          project.nodes[copy.id] = copy;
        });

        // 目标已经不存在的链接（外部节点被删等）在这里丢掉
        Object.keys(clones).forEach(function (id) {
          project.nodes[id].links = project.nodes[id].links.filter(function (link) {
            return linkIsValid(link, id);
          });
        });

        var pasted = clipboard.roots.map(function (oldId) { return map[oldId]; });
        pasted.forEach(function (id) { list.splice(index++, 0, id); });
        if (parentId && project.nodes[parentId]) project.nodes[parentId].collapsed = false;
        selection.nodeIds = pasted;
        selection.nodeId = pasted[0];
        selection.axisId = null;
      });

      return { ids: clipboard.roots.map(function (oldId) { return map[oldId]; }), missingAssets: missingAssets };
    }

    /**
     * 原地复制一份，紧跟在原节点后面。
     * 不能对每个 id 各调一次 paste()：paste 用的是整个剪贴板，
     * n 个节点会各粘 n 份，结果是 n² 而不是 n。
     * 这里把复制品依次插回原位，一次提交完成。
     */
    function duplicateNodes(ids) {
      var tops = topmost(ids.filter(function (id) { return !!project.nodes[id]; }));
      if (!tops.length) return [];

      // 每个原节点各自记下插入位置（同级、紧跟其后）
      var spots = tops.map(function (id) {
        return { id: id, loc: locate(id) };
      }).filter(function (spot) { return !!spot.loc; });
      if (!spots.length) return [];

      // 复制整批（含子树）到剪贴板，再克隆一份出来
      var saved = clipboard;
      copyNodes(tops);
      var source = clipboard;
      clipboard = saved;

      var map = {};
      Object.keys(source.nodes).forEach(function (oldId) { map[oldId] = TL.uid('nd'); });

      var clones = {};
      Object.keys(source.nodes).forEach(function (oldId) {
        var copy = TL.clone(source.nodes[oldId]);
        copy.id = map[oldId];
        copy.children = [];
        clones[copy.id] = copy;
      });
      // 子树关系在副本之间重建
      Object.keys(source.nodes).forEach(function (oldId) {
        clones[map[oldId]].children = source.nodes[oldId].children.map(function (kid) {
          return map[kid];
        });
      });

      var results = [];
      commit('原地复制 ' + tops.length + ' 个节点', function () {
        Object.keys(clones).forEach(function (id) { project.nodes[id] = clones[id]; });
        // 副本内部的链接指向副本自己；其余链接按原样保留
        Object.keys(clones).forEach(function (id) {
          project.nodes[id].links = project.nodes[id].links.map(function (link) {
            if (link.type === 'node' && map[link.target]) {
              return { type: 'node', target: map[link.target], label: link.label };
            }
            return link;
          }).filter(function (link) { return linkIsValid(link, id); });
        });

        // 每个顶层节点后面插一个副本；倒着插，前面节点的下标不受影响
        spots.slice().reverse().forEach(function (spot) {
          var at = spot.loc.list.indexOf(spot.id);
          if (at < 0) return;
          spot.loc.list.splice(at + 1, 0, map[spot.id]);
        });

        results = tops.map(function (id) { return map[id]; });
        selection.nodeIds = results.slice();
        selection.nodeId = results[0] || null;
        selection.axisId = null;
      });

      return results;
    }

    /**
     * 标记「已主动保存」。kind：'file' 存成 zip（默认，兼容旧调用）/ 'draft' 存为草稿。
     * when 不给时取当前时间。
     */
    function markSaved(kind, when) {
      savedFingerprint = fingerprint(project);
      // 当前状态即保存点；它在撤销栈里的位置是「栈顶之上」
      savedStackIndex = null;
      lastSavedAt = when || new Date().toISOString();
      lastSavedKind = kind === 'draft' ? 'draft' : 'file';
      // 保存点必须是一个可以撤销回来的位置：断开输入合并，
      // 否则保存后的第一次输入会并进保存前的那一步，撤销不到保存点。
      lastCoalesceKey = null;
      emit({ label: '已保存', origin: 'io' });
    }

    /**
     * 标记「当前内容还没有任何保存点」。
     * 用于删掉当前草稿之后：编辑区内容还在，但已经不属于任何已保存的草稿或文件，
     * 状态回到「已修改，尚未保存」，等用户下一次真正的改动再生成新的草稿。
     */
    function markUnsaved() {
      savedFingerprint = '\u0000unsaved';
      savedStackIndex = null;
      lastSavedAt = '';
      lastSavedKind = '';
      lastCoalesceKey = null;
      emit({ label: '草稿已删除', origin: 'io' });
    }

    /* ---------------- 页面与轴 ---------------- */

    function setActivePage(pageId) {
      if (!findPage(pageId) || project.settings.activePage === pageId) return;
      commit('切换页面', function () {
        project.settings.activePage = pageId;
        selection.nodeId = null;
        selection.nodeIds = [];
        selection.axisId = null;
      }, { origin: 'view', transient: true });
    }

    /**
     * 挑一个没被占用的页面默认名：页面一、页面二……
     * 不能直接用 pages.length + 1 —— 删掉中间的页面后 length 会变小，
     * 新建的页面就会和已有页面重名（有「页面三」时又建出一个「页面三」）。
     */
    function nextPageTitle() {
      var used = {};
      project.pages.forEach(function (p) {
        if (p && typeof p.title === 'string') used[p.title] = true;
      });
      for (var n = 1; n <= 999; n++) {
        var title = '页面' + TL.cnNum(n);
        if (!used[title]) return title;
      }
      return '页面' + TL.cnNum(project.pages.length + 1);
    }

    function addPage(title) {
      var page = {
        id: TL.uid('pg'),
        title: title || nextPageTitle(),
        axes: [{ id: TL.uid('ax'), title: '主时间轴', nodes: [] }],
        unfiled: []
      };
      commit('新增页面', function () {
        project.pages.push(page);
        project.settings.activePage = page.id;
        selection.nodeId = null;
        selection.nodeIds = [];
        selection.axisId = null;
      });
      return page.id;
    }

    function deletePage(pageId) {
      if (project.pages.length <= 1) return false;
      var index = project.pages.findIndex(function (p) { return p.id === pageId; });
      if (index < 0) return false;
      var page = project.pages[index];
      var removed = [];
      var removedAxes = [];
      page.axes.forEach(function (axis) {
        removedAxes.push(axis.id);
        axis.nodes.forEach(function (nid) { removed = removed.concat(subtreeIds(nid)); });
      });
      // 未归类区里的节点也要一起删，否则会变成谁也不管的孤儿
      (page.unfiled || []).forEach(function (nid) {
        removed = removed.concat(subtreeIds(nid));
      });
      commit('删除页面', function () {
        project.pages.splice(index, 1);
        removed.forEach(function (id) { delete project.nodes[id]; });
        // 别页指向本页节点或时间轴的链接一并清掉
        pruneLinks(removed, removedAxes);
        if (project.settings.activePage === pageId) {
          project.settings.activePage = project.pages[Math.min(index, project.pages.length - 1)].id;
        }
        selection.nodeId = null;
        selection.nodeIds = [];
        selection.axisId = null;
      });
      return true;
    }

    function setPageTitle(pageId, title) {
      var page = findPage(pageId);
      if (!page || page.title === title) return;
      commit('修改页面名称', function () {
        page.title = title;
      }, { coalesce: 'pagetitle:' + pageId, origin: 'panel' });
    }

    function addAxis(pageId, title) {
      var page = findPage(pageId);
      if (!page) return null;
      var axis = {
        id: TL.uid('ax'),
        title: title || '时间轴 ' + (page.axes.length + 1),
        nodes: []
      };
      commit('新增时间轴', function () {
        page.axes.push(axis);
      });
      return axis.id;
    }

    function deleteAxis(axisId) {
      var found = findAxis(axisId);
      if (!found || found.page.axes.length <= 1) return false;
      var removed = [];
      found.axis.nodes.forEach(function (nid) { removed = removed.concat(subtreeIds(nid)); });
      commit('删除时间轴', function () {
        found.page.axes.splice(found.index, 1);
        removed.forEach(function (id) { delete project.nodes[id]; });
        // 指向这条轴、以及轴上节点的链接一并清掉
        pruneLinks(removed, [axisId]);
        if (selection.axisId === axisId) selection.axisId = null;
      });
      return true;
    }

    function setAxisTitle(axisId, title) {
      var found = findAxis(axisId);
      if (!found || found.axis.title === title) return;
      commit('修改时间轴名称', function () {
        found.axis.title = title;
      }, { coalesce: 'axistitle:' + axisId, origin: 'panel' });
    }

    function moveAxis(axisId, index) {
      var found = findAxis(axisId);
      if (!found) return false;
      var to = Math.max(0, Math.min(index, found.page.axes.length - 1));
      if (to === found.index) return false;
      commit('调整时间轴顺序', function () {
        found.page.axes.splice(found.index, 1);
        found.page.axes.splice(to, 0, found.axis);
      });
      return true;
    }

    /* ---------------- 视图与项目级 ---------------- */

    function setView(view) {
      if (view !== 'vertical' && view !== 'horizontal') return;
      if (project.settings.view === view) return;
      commit(view === 'vertical' ? '切换为纵向' : '切换为横向', function () {
        project.settings.view = view;
      }, { origin: 'view', transient: true });
    }

    function setProjectTitle(title) {
      if (project.meta.title === title) return;
      commit('修改项目名', function () {
        project.meta.title = title;
      }, { coalesce: 'projecttitle', origin: 'panel' });
    }

    function setConnector(style) {
      var next = TL.connectorStyle(style);
      if (project.settings.connector === next) return;
      commit('修改连接线样式', function () {
        project.settings.connector = next;
      }, { origin: 'view', transient: true });
    }

    /* ---------------- 撤销 / 重做 ---------------- */

    function swap(snapshot) {
      var old = { project: project, selection: TL.clone(selection) };

      // 快照里带着 settings（视图方向、连接线样式、当前页），
      // 但那些是「我现在想怎么看」，不是内容。撤销内容时不该把它们一起还原——
      // 否则用户改完内容切到横向，一按撤销就被弹回纵向。
      // 当前页也保留：撤销别的页面的改动时，不该把用户正在看的页面换走。
      var keepView = project.settings.view;
      var keepConnector = project.settings.connector;
      var keepPage = project.settings.activePage;

      project = snapshot.project;
      project.settings.view = keepView;
      project.settings.connector = keepConnector;
      project.settings.activePage = keepPage;

      // 折叠状态同理：它是浏览状态，不是内容。
      // 让每个节点的折叠状态保持撤销前的样子。
      Object.keys(old.project.nodes).forEach(function (id) {
        if (project.nodes[id] && old.project.nodes[id]) {
          project.nodes[id].collapsed = old.project.nodes[id].collapsed;
        }
      });

      selection = {
        nodeId: snapshot.selection.nodeId,
        nodeIds: (snapshot.selection.nodeIds || []).slice(),
        axisId: snapshot.selection.axisId
      };
      pruneSelection();
      if (!findPage(project.settings.activePage)) {
        project.settings.activePage = project.pages[0].id;
      }
      return old;
    }

    function undo() {
      if (!undoStack.length) return null;
      var poppedAt = undoStack.length - 1;
      var snapshot = undoStack.pop();
      // 弹掉的正是保存点：它回到了「当前状态」，标记为 null。
      // 其余情况出栈不改变已有元素的下标，不要动。
      if (savedStackIndex === poppedAt) savedStackIndex = null;
      var label = snapshot.label;
      var old = swap(snapshot);
      old.label = label;
      redoStack.push(old);
      lastCoalesceKey = null;
      emit({ label: '撤销：' + label, origin: 'undo' });
      return label;
    }

    function redo() {
      if (!redoStack.length) return null;
      var snapshot = redoStack.pop();
      var label = snapshot.label;
      var old = swap(snapshot);
      old.label = label;
      undoStack.push(old);
      // 重做前「当前状态就是保存点」时，它随 old 被压进了栈尾
      if (savedStackIndex === null) savedStackIndex = undoStack.length - 1;
      lastCoalesceKey = null;
      emit({ label: '重做：' + label, origin: 'redo' });
      return label;
    }

    /* ---------------- 存取 ---------------- */

    /**
     * 序列化为 JSON 文本。prune=true 时丢弃没有任何节点引用的素材，
     * 让保存出来的包保持干净。
     */
    function serialize(options) {
      var opts = options || {};
      var data = TL.clone(project);
      if (opts.prune !== false) {
        Object.keys(data.assets).forEach(function (id) {
          if (assetUsage(id) === 0) delete data.assets[id];
        });
      }
      return JSON.stringify(data, null, 2);
    }

    /**
     * 载入一份新项目，替换当前内容并清空撤销栈。
     * opts.unsaved 为真表示「这份内容还没存成文件」（例如从草稿恢复）：
     * 此时不把当前状态当成保存点，否则状态栏会谎报「已保存」。
     */
    function load(raw, opts) {
      opts = opts || {};
      var result = normalize(raw);
      project = result.project;
      selection = { nodeId: null, nodeIds: [], axisId: null };
      undoStack.length = 0;
      redoStack.length = 0;
      lastCoalesceKey = null;
      savedStackIndex = null;
      // 未保存状态：保存点设成一个不可能出现的指纹，isDirty() 恒为真
      savedFingerprint = opts.unsaved ? '\u0000unsaved' : fingerprint(project);
      lastSavedAt = opts.savedAt || '';
      // 草稿恢复后即使还有未保存改动，也保留「上次存为草稿于」的时间供状态栏显示
      lastSavedKind = opts.savedKind === 'draft' ? 'draft' : (opts.unsaved ? '' : 'file');
      emit({ label: '已载入项目', origin: 'io' });
      return result.warnings;
    }

    function reset() {
      project = emptyProject();
      selection = { nodeId: null, nodeIds: [], axisId: null };
      undoStack.length = 0;
      redoStack.length = 0;
      lastCoalesceKey = null;
      savedStackIndex = null;
      savedFingerprint = fingerprint(project);
      lastSavedAt = '';
      lastSavedKind = '';
      emit({ label: '新建项目', origin: 'io' });
    }

    return {
      // 数据
      get project() { return project; },
      get selection() { return selection; },
      get clipboard() { return clipboard; },
      // 查询
      findPage: findPage,
      findAxis: findAxis,
      findNode: findNode,
      locate: locate,
      containerList: containerList,
      isInside: isInside,
      subtreeIds: subtreeIds,
      docOrder: docOrder,
      pageOrder: pageOrder,
      activePage: activePage,
      nodeCount: nodeCount,
      assetUsage: assetUsage,
      isDirty: isDirty,
      selectedIds: selectedIds,
      // 节点
      addSibling: addSibling,
      addSiblingBefore: addSiblingBefore,
      addNodeToAxis: addNodeToAxis,
      addChild: addChild,
      addUnfiled: addUnfiled,
      unfiledId: unfiledId,
      deleteNode: deleteNode,
      deleteNodes: deleteNodes,
      moveNode: moveNode,
      moveNodes: moveNodes,
      canContain: canContain,
      setField: setField,
      toggleCollapse: toggleCollapse,
      // 媒体与素材
      removeMedia: removeMedia,
      setMediaCaption: setMediaCaption,
      addAsset: addAsset,
      embedPathAssets: embedPathAssets,
      // 链接
      addLink: addLink,
      setLink: setLink,
      removeLink: removeLink,
      // 选择与批量
      select: select,
      selectAll: selectAll,
      setColorForNodes: setColorForNodes,
      // 剪贴板
      copyNodes: copyNodes,
      cutNodes: cutNodes,
      paste: paste,
      duplicateNodes: duplicateNodes,
      // 页面与轴
      setActivePage: setActivePage,
      addPage: addPage,
      deletePage: deletePage,
      setPageTitle: setPageTitle,
      addAxis: addAxis,
      deleteAxis: deleteAxis,
      setAxisTitle: setAxisTitle,
      moveAxis: moveAxis,
      // 视图与项目
      setView: setView,
      setConnector: setConnector,
      setProjectTitle: setProjectTitle,
      // 历史
      commit: commit,
      batch: batch,
      undo: undo,
      redo: redo,
      canUndo: function () { return undoStack.length > 0; },
      canRedo: function () { return redoStack.length > 0; },
      // 存取
      serialize: serialize,
      load: load,
      reset: reset,
      markSaved: markSaved,
      markUnsaved: markUnsaved,
      get lastSavedAt() { return lastSavedAt; },
      get lastSavedKind() { return lastSavedKind; },
      // 订阅
      subscribe: function (fn) { listeners.push(fn); }
    };
  }

  TL.emptyProject = emptyProject;
  TL.normalizeProject = normalize;
  TL.createStore = createStore;
  TL.LINK_TYPES = LINK_TYPES;
})(typeof window !== 'undefined' ? window : globalThis);
