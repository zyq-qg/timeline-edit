/* 搜索定位：Ctrl+K 打开，按标题 / 正文 / 时刻 / 链接文字找节点。
 *
 * 只做「找到并跳过去」——切页、展开祖先、选中、滚入视野整条链路复用
 * TL.links.gotoNode()，和节点链接跳转是同一套逻辑。
 *
 * 搜索是纯内存遍历（节点几十到几百个），不做索引，每次输入重新算一遍。
 */
(function (global) {
  'use strict';

  var TL = global.TL || {};

  var overlay = null;
  var input = null;
  var listEl = null;
  var scopeEl = null;
  var hintEl = null;
  /** 当前的结果列表 */
  var results = [];
  /** 高亮第几条 */
  var active = 0;
  /** 'all' 搜全部页面；'page' 只搜当前页面 */
  var scope = 'all';
  /** 打开搜索前焦点在哪，关闭时还回去 */
  var previousFocus = null;

  /* ------------------------------------------------------------------ */
  /* 匹配                                                                */
  /* ------------------------------------------------------------------ */

  /** 把查询拆成若干个关键词，空查询返回空数组 */
  function keywords(query) {
    return String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  }

  /** 一段文字里是否含某个关键词 */
  function hasWord(text, word) {
    return !!text && String(text).toLowerCase().indexOf(word) >= 0;
  }

  /**
   * 算一个节点的匹配情况。
   * 返回 null 表示没命中，否则 {fields: ['标题', '正文'], score}
   *
   * 规则是「每个关键词都要在这个节点的某处出现」，但**不要求出现在同一个字段里**——
   * 搜「开场 地板」时，标题里有「开场」、正文里有「地板」，这条就该算命中。
   * 命中的字段按各自贡献的权重累加，用来排序。
   */
  function matchNode(store, node, words) {
    if (!words.length) return null;

    // 每个字段一个桶：记录这个字段命中了哪些关键词
    var buckets = [
      { label: '标题', weight: 0, text: node.title },
      { label: '时刻', weight: 20, text: node.time },
      { label: '正文', weight: 40, text: node.body },
      { label: '链接', weight: 60, text: linkTextOf(store, node) }
    ];
    buckets.forEach(function (bucket) {
      bucket.hits = words.filter(function (word) { return hasWord(bucket.text, word); });
    });

    // 每个关键词至少要在某个字段里出现过
    var covered = words.every(function (word) {
      return buckets.some(function (bucket) { return bucket.hits.indexOf(word) >= 0; });
    });
    if (!covered) return null;

    var fields = [];
    var score = 0;
    buckets.forEach(function (bucket) {
      if (!bucket.hits.length) return;
      fields.push(bucket.label);
      // 只按「命中了哪几个字段」排序：标题命中最好（权重 0），
      // 只有正文 / 链接命中的往后排
      score += bucket.weight;
    });

    return { fields: fields, score: score };
  }

  /** 一个节点所有链接的可搜索文字拼在一起 */
  function linkTextOf(store, node) {
    return node.links.map(function (link) {
      return [link.label, link.target, TL.links.describe(store, link)].join(' ');
    }).join(' ');
  }

  /** 在给定页面范围内搜索，返回按相关度排好的结果 */
  function search(store, query, opts) {
    opts = opts || {};
    var words = keywords(query);
    if (!words.length) return [];

    var currentPageId = store.project.settings.activePage;
    var pages = opts.scope === 'page'
      ? [store.findPage(currentPageId)].filter(Boolean)
      : store.project.pages;

    var found = [];
    pages.forEach(function (page) {
      page.axes.forEach(function (axis) {
        axis.nodes.forEach(function (rootId) {
          // 用显式栈遍历，避免深层嵌套时递归爆栈
          var stack = [rootId];
          while (stack.length) {
            var id = stack.pop();
            var node = store.findNode(id);
            if (!node) continue;
            var hit = matchNode(store, node, words);
            if (hit) {
              found.push({
                nodeId: id,
                node: node,
                page: page,
                axis: axis,
                fields: hit.fields,
                // 当前页面的结果往前排，其次看命中字段
                score: hit.score + (page.id === currentPageId ? 0 : 1000)
              });
            }
            // 倒序压栈，保证同层按显示顺序出栈
            for (var i = node.children.length - 1; i >= 0; i--) {
              stack.push(node.children[i]);
            }
          }
        });
      });
    });

    found.sort(function (a, b) {
      if (a.score !== b.score) return a.score - b.score;
      return store.docOrder(a.nodeId) - store.docOrder(b.nodeId);
    });
    return found;
  }

  /* ------------------------------------------------------------------ */
  /* 界面                                                                */
  /* ------------------------------------------------------------------ */

  function close() {
    if (!overlay) return;
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
    input = null;
    listEl = null;
    scopeEl = null;
    hintEl = null;
    results = [];
    active = 0;
    document.removeEventListener('keydown', onKey, true);
    if (previousFocus && previousFocus.focus) {
      try { previousFocus.focus(); } catch (err) { /* 元素可能已被重绘掉 */ }
    }
    previousFocus = null;
  }

  function onKey(event) {
    if (!overlay) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveActive(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveActive(-1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(active);
    }
  }

  function moveActive(delta) {
    if (!results.length) return;
    active = (active + delta + results.length) % results.length;
    renderList();
    var row = listEl.querySelector('.search-item.is-active');
    if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
  }

  function choose(index) {
    var hit = results[index];
    if (!hit) return;
    close();
    TL.links.gotoNode(TL.store, hit.nodeId);
  }

  function renderList() {
    TL.clear(listEl);
    if (!results.length) {
      listEl.appendChild(TL.h('li', { class: 'search-empty' },
        input && input.value.trim() ? '没有匹配的节点' : '输入关键词开始搜索'));
      hintEl.textContent = '';
      return;
    }
    hintEl.textContent = results.length + ' 个结果';

    results.forEach(function (hit, index) {
      var node = hit.node;
      var path = TL.links.nodePath(TL.store, hit.nodeId);
      // 路径里已经含标题，去掉最后一段只留祖先，避免标题重复两遍
      var ancestors = path.split(' › ');
      ancestors.pop();
      var where = [hit.page.title].concat(ancestors).join(' › ');

      listEl.appendChild(TL.h('li', {
        class: 'search-item' + (index === active ? ' is-active' : ''),
        dataset: { index: String(index) },
        onclick: function () { choose(index); },
        onmousemove: function () {
          if (active === index) return;
          active = index;
          Array.prototype.forEach.call(listEl.querySelectorAll('.search-item'), function (el, i) {
            el.classList.toggle('is-active', i === index);
          });
        }
      }, [
        TL.h('div', { class: 'search-item-main' }, [
          TL.h('span', { class: 'search-item-title' }, node.title || '未命名节点'),
          hit.fields.length
            ? TL.h('span', { class: 'search-item-fields' }, hit.fields.join(' / '))
            : null
        ]),
        TL.h('div', { class: 'search-item-where' }, where),
        node.body && hit.fields.indexOf('正文') >= 0
          ? TL.h('div', { class: 'search-item-excerpt' }, excerpt(node.body, keywords(input.value)))
          : null
      ]));
    });
  }

  /** 正文命中时截一小段带关键词的上下文 */
  function excerpt(text, words) {
    var lower = text.toLowerCase();
    var at = -1;
    for (var i = 0; i < words.length; i++) {
      var found = lower.indexOf(words[i]);
      if (found >= 0) { at = found; break; }
    }
    if (at < 0) return text.slice(0, 60);
    var start = Math.max(0, at - 20);
    var piece = text.slice(start, start + 70);
    return (start > 0 ? '…' : '') + piece + (start + 70 < text.length ? '…' : '');
  }

  function refresh() {
    if (!overlay) return;
    results = search(TL.store, input.value, { scope: scope });
    active = 0;
    renderList();
  }

  function scopeButton(value, label) {
    return TL.h('button', {
      class: 'seg-btn' + (scope === value ? ' is-active' : ''),
      type: 'button',
      dataset: { scope: value },
      onclick: function () {
        if (scope === value) return;
        scope = value;
        Array.prototype.forEach.call(scopeEl.querySelectorAll('.seg-btn'), function (btn) {
          btn.classList.toggle('is-active', btn.dataset.scope === scope);
        });
        refresh();
        if (input) input.focus();
      }
    }, label);
  }

  function open() {
    if (overlay) return;
    previousFocus = document.activeElement;
    results = [];
    active = 0;

    input = TL.h('input', {
      class: 'search-input',
      type: 'text',
      placeholder: '搜索标题、正文、时刻、链接…',
      'aria-label': '搜索节点',
      oninput: function () { refresh(); }
    });

    listEl = TL.h('ul', { class: 'search-list', role: 'listbox' });
    hintEl = TL.h('span', { class: 'search-hint' }, '');
    scopeEl = TL.h('span', { class: 'seg' }, [
      scopeButton('all', '全部页面'),
      scopeButton('page', '当前页面')
    ]);

    var box = TL.h('div', {
      class: 'search-box',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': '搜索节点'
    }, [
      TL.h('div', { class: 'search-head' }, [input, scopeEl]),
      listEl,
      TL.h('div', { class: 'search-foot' }, [
        hintEl,
        TL.h('span', { class: 'search-keys' }, '↑↓ 选择 · 回车 跳转 · Esc 关闭')
      ])
    ]);

    overlay = TL.h('div', {
      class: 'search-overlay',
      onmousedown: function (event) {
        if (event.target === overlay) close();
      }
    }, box);

    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey, true);
    renderList();
    input.focus();
  }

  /** Ctrl+K：打开；已经开着就关掉（当作开关用） */
  function toggle() {
    if (overlay) close(); else open();
  }

  TL.search = {
    open: open,
    close: close,
    toggle: toggle,
    search: search,
    get isOpen() { return !!overlay; }
  };
})(window);
