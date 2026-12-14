/* 草稿会话管理与草稿列表界面（v0.6）。
 *
 * 和 js/draft.js 的分工：draft.js 只负责「存、取、删」，这里决定
 * 什么时候写、写哪一条、恢复 / 删除时怎么处理当前编辑区。
 *
 * 核心规则：
 *   1. 每份草稿有稳定的 key（dr_...），改标题、改文件名、另存为都不换键。
 *      当前编辑会话绑定一个 currentKey；保存 zip 或存草稿都不会丢别的记录。
 *   2. 同一份草稿只有一条：用户点「保存为草稿」是立刻写一次，把 manual 置为 true；
 *      之后的自动草稿继续更新同一条记录，只把 dirty 置为 true。
 *   3. manual 的草稿常驻，只有用户明确删除才消失。
 *   4. 临时自动草稿（manual:false）只用于崩溃恢复，保存 zip / 放弃修改时清掉。
 *   5. 删除当前草稿后不再自动写回，直到用户下一次真正的改动才生成新的临时草稿。
 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var store = null;
  var currentKey = null;      // 当前编辑会话绑定的草稿 ID；空表示还没写过
  var pending = false;        // 有没有一份还没写进去的改动（离开页面前要补写）
  var timer = null;
  var suppressAuto = false;   // 删除当前草稿后为真：下次真正的改动之前不自动写
  var writing = Promise.resolve();   // 串行化写队列，避免旧的自动写覆盖刚保存的手动写
  var deletedKeys = {};      // 明确删除过的键：排队中的旧自动写不能把它们复活
  var listBox = null;         // 草稿列表弹窗的 .dialog 元素

  function init(s) {
    store = s;
  }

  function nowIso() { return new Date().toISOString(); }

  /* ------------------------------------------------------------------ */
  /* 读写                                                                */
  /* ------------------------------------------------------------------ */

  /**
   * 写一次草稿。opts.manual 为真表示用户主动保存（立刻落盘、标记已保存）；
   * 否则是自动草稿（同一份记录，只标 dirty）。
   * 返回 Promise<record|null>。
   *
   * 串行化：上一次写完成之后再读旧记录、决定写什么，避免自动写与手动写互相覆盖。
   * 自动写只在记录已存在时更新：被删除的草稿不会被排队的旧快照复活。
   */
  function write(opts) {
    opts = opts || {};
    // 以调用时刻的状态为准：先取一份快照，后面的改动另算一次
    var snapshot = {
      title: store.project.meta.title || '未命名项目',
      fileName: TL.fsio.fileName || '',
      json: store.serialize()
    };
    var key = currentKey || (currentKey = TL.draft.newKey());
    var task = writing.then(function () {
      return TL.draft.get(key).then(function (old) {
        // 用户明确删掉的草稿，排队中的旧自动写不能把它复活；只有主动保存可以新建。
        if (!opts.manual && !old && deletedKeys[key]) return null;
        var now = nowIso();
        var record = {
          key: key,
          title: snapshot.title,
          fileName: snapshot.fileName,
          json: snapshot.json,
          createdAt: (old && old.createdAt) || now,
          updatedAt: now,
          savedAt: (old && old.savedAt) || '',
          savedKind: (old && old.savedKind) || '',
          manual: !!(old && old.manual),
          dirty: true
        };
        if (opts.manual) {
          record.savedAt = now;
          record.savedKind = 'draft';
          record.manual = true;
          record.dirty = false;
          delete deletedKeys[key];
        }
        return TL.draft.put(record).then(function () { return record; });
      });
    });
    writing = task.catch(function () { return null; });
    return task.catch(function (err) {
      console.warn('写草稿失败：', err && err.message);
      return null;
    });
  }

  /** 立刻把待写的自动草稿补写出去 */
  function flush() {
    if (!pending) return Promise.resolve(null);
    pending = false;
    clearTimeout(timer);
    timer = null;
    if (suppressAuto || !store.isDirty()) return Promise.resolve(null);
    return write({ manual: false });
  }

  /** 改动发生后调用：等输入停下来再写，避免每敲一个字都序列化一遍 */
  function schedule() {
    // 删除当前草稿后的第一次真正改动：解除抑制，重新开始生成临时草稿
    if (suppressAuto) suppressAuto = false;
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(function () {
      timer = null;
      flush();
    }, TL.DRAFT_DEBOUNCE_MS);
  }

  /** 取消待写的自动草稿（放弃修改 / 新建 / 打开时用） */
  function cancelPending() {
    pending = false;
    clearTimeout(timer);
    timer = null;
  }

  /**
   * 用户主动保存当前项目为草稿。不打包 zip、不下载，只写 IndexedDB。
   * 返回 Promise<record|null>。
   */
  function saveManual() {
    cancelPending();
    var p = write({ manual: true }).then(function (record) {
      if (!record) {
        TL.ui.toast('草稿保存失败：浏览器本地存储不可用', 'warn');
        return null;
      }
      store.markSaved('draft', record.savedAt);
      suppressAuto = false;
      TL.ui.toast('草稿已保存于 ' + TL.formatTime(record.savedAt));
      if (listBox) refreshList(listBox);
      return record;
    });
    return p;
  }

  /* ------------------------------------------------------------------ */
  /* 与 zip 保存 / 新建 / 打开的配合                                      */
  /* ------------------------------------------------------------------ */

  /** 当前绑定的是临时自动草稿（没有主动保存过） */
  function currentIsTemp() {
    if (!currentKey) return Promise.resolve(false);
    return TL.draft.get(currentKey).then(function (rec) {
      return !!(rec && !rec.manual);
    });
  }

  /** 删掉当前绑定的临时自动草稿（保存 zip 成功、放弃修改、新建、打开时用） */
  function dropTemp() {
    cancelPending();
    var key = currentKey;
    if (!key) return Promise.resolve(false);
    var task = writing.then(function () {
      return TL.draft.get(key).then(function (rec) {
        if (!rec) return false;
        if (rec.manual) return false;   // 已保存草稿绝不自动删
        // 队列里可能还有一次旧快照的写没完成：它可能把刚删掉的内容又写了回去。
        // 所以删除后再确认一次确实不在了（写队列已清空，这一步之后不会再有旧的写）。
        return TL.draft.remove(key).then(function () {
          return TL.draft.get(key);
        }).then(function (left) {
          return left ? TL.draft.remove(key).then(function () { return true; }) : true;
        });
      });
    });
    writing = task.catch(function () { return null; });
    return task.catch(function () { return false; });
  }

  /**
   * 保存 zip 成功之后：临时自动草稿删掉；已保存草稿保留并更新为「已存文件」。
   * 不改变 currentKey —— 这份草稿还对应着当前编辑会话。
   */
  function afterFileSave() {
    cancelPending();
    var key = currentKey;
    if (!key) return Promise.resolve();
    var task = writing.then(function () {
      return TL.draft.get(key).then(function (rec) {
        if (!rec || !rec.manual) {
          // 临时自动草稿已完成使命：删掉，并解除绑定。
          // 之后若继续修改，会以新的键重新生成临时草稿。
          return TL.draft.remove(key).then(function () {
            if (currentKey === key) currentKey = null;
          });
        }
        // 已保存草稿只更新记录，编辑会话继续绑着它（currentKey 不动）。
        // 保存 zip 时 store.markSaved 已触发过渲染；这里若改了状态要再通知界面刷新。
        var now = nowIso();
        rec.savedKind = 'file';
        rec.savedAt = store.lastSavedAt || now;
        rec.updatedAt = now;
        rec.dirty = false;
        rec.fileName = TL.fsio.fileName || rec.fileName;
        rec.title = store.project.meta.title || rec.title;
        rec.json = store.serialize();
        return TL.draft.put(rec);
      });
    });
    writing = task.catch(function () { return null; });
    return task.catch(function () { return null; });
  }

  /** 删掉一个已保存草稿（不碰编辑区）：只给「先存为草稿再恢复」里临时生成的用 */
  function removeSaved(key) {
    if (!key) return Promise.resolve(false);
    var task = writing.then(function () {
      return TL.draft.remove(key).then(function () { return true; });
    });
    writing = task.catch(function () { return null; });
    return task.catch(function () { return false; });
  }

  /** 新建 / 打开项目之前：放弃当前改动，临时自动草稿清掉，解绑当前会话 */
  function abandonCurrent() {
    var p = dropTemp();
    currentKey = null;
    suppressAuto = false;
    return p;
  }

  /** 新建 / 打开完成后：新会话不再指向旧草稿 */
  function resetSession() {
    cancelPending();
    currentKey = null;
    suppressAuto = false;
  }

  /**
   * 撤销 / 重做回到了保存点（store.isDirty() 为假）：待写的自动草稿取消，
   * 已保存草稿的内容同步回保存时的样子并标为干净——否则列表里会留着一份
   * 标着「有未保存的改动」、内容却已经被撤销掉的记录。
   */
  function settled() {
    cancelPending();
    var key = currentKey;
    if (!key) return Promise.resolve(null);
    var snapshot = {
      title: store.project.meta.title || '未命名项目',
      fileName: TL.fsio.fileName || '',
      json: store.serialize()
    };
    var task = writing.then(function () {
      return TL.draft.get(key).then(function (old) {
        if (!old || !old.manual) {
          // 临时自动草稿：内容撤销回了初始状态，草稿也没用了，删掉并解绑
          return TL.draft.remove(key).then(function () {
            if (currentKey === key) currentKey = null;
          });
        }
        old.title = snapshot.title;
        old.fileName = snapshot.fileName;
        old.json = snapshot.json;
        old.updatedAt = nowIso();
        old.dirty = false;
        return TL.draft.put(old).then(function () { return old; });
      });
    });
    writing = task.catch(function () { return null; });
    return task.catch(function () { return null; });
  }

  /* ------------------------------------------------------------------ */
  /* 启动恢复                                                            */
  /* ------------------------------------------------------------------ */

  /**
   * 启动时看看有没有上次没存盘的「临时」草稿。
   * 已保存的草稿（manual:true）常驻列表，不弹框打扰，用户从草稿列表里自己恢复。
   * 历史遗留的多条临时草稿：全部在列表里可见，这里只取最新一条提示。
   */
  function restoreOnStart() {
    return TL.draft.list().then(function (records) {
      var temps = records.filter(function (r) { return !r.manual; });
      if (!temps.length) return null;
      var record = temps[0];
      var when = TL.formatTime(record.updatedAt, true);
      var name = record.title || '未命名项目';
      var others = temps.length - 1;

      function apply() {
        // 直接把这条记录载入编辑区并绑定会话（不经过 restore 的确认流程）
        cancelPending();
        store.load(JSON.parse(record.json), {
          unsaved: true,
          savedAt: record.savedAt || '',
          savedKind: ''
        });
        if (record.fileName) TL.fsio.adoptFileName(record.fileName);
        currentKey = record.key;
        suppressAuto = false;
        var missing = missingCount();
        TL.ui.toast('已恢复草稿「' + name + '」' +
          (missing ? '；' + missing + ' 个素材需要重新关联' : ''), missing ? 'warn' : '');
        return null;
      }

      if (TL.draft.muted) {
        // 用户选了不再提示：直接恢复，别丢东西
        return apply();
      }

      var muteBox = TL.h('input', { type: 'checkbox' });
      return TL.ui.dialog({
        title: '恢复上次的草稿？',
        content: [
          TL.h('p', { class: 'dialog-text' },
            '发现「' + name + '」有一份没保存的改动，最后修改于 ' + when + '。'),
          TL.h('p', { class: 'dialog-hint' },
            '草稿只存了文字和结构，图片 / 视频需要重新关联。'),
          others > 0 ? TL.h('p', { class: 'dialog-hint' },
            '另外还有 ' + others + ' 份草稿，可以点顶栏的「草稿」查看。') : null,
          TL.h('label', { class: 'check' }, [muteBox, TL.h('span', null, '本次会话不再提示')])
        ],
        actions: [
          { label: '丢弃草稿', value: 'discard' },
          { label: '恢复', value: 'restore', primary: true }
        ],
        dismissValue: 'discard'
      }).then(function (choice) {
        if (muteBox.checked) TL.draft.setMuted(true);
        if (choice === 'restore') return apply();
        return TL.draft.remove(record.key).then(function () {
          TL.ui.toast('已丢弃那份草稿');
          return null;
        });
      });
    }).catch(function (err) {
      console.warn('读取草稿失败：', err && err.message);
      return null;
    });
  }

  function missingCount() {
    return TL.assets.missing(store.project).length;
  }

  /** 把一条草稿记录载入编辑区，并把当前会话绑定到它 */
  function applyRecord(record) {
    cancelPending();
    store.load(JSON.parse(record.json), {
      unsaved: record.dirty === true || !record.manual,
      savedAt: record.savedAt || '',
      savedKind: record.savedKind || ''
    });
    if (record.fileName) TL.fsio.adoptFileName(record.fileName);
    currentKey = record.key;
    suppressAuto = false;
  }

  /* ------------------------------------------------------------------ */
  /* 恢复 / 删除（草稿列表里用）                                          */
  /* ------------------------------------------------------------------ */

  /** 把当前编辑区的内容立即存成草稿（若当前已有草稿就是更新它） */
  function saveCurrentForSwitch() {
    cancelPending();
    return write({ manual: true }).then(function (record) {
      if (record) store.markSaved('draft', record.savedAt);
      return record;
    });
  }

  /**
   * 恢复一条草稿。当前有未保存的改动时先问：
   *   先存为草稿再恢复 / 直接恢复 / 取消。
   * 返回 Promise<boolean>：是否真的恢复了。
   */
  function restore(record) {
    if (!record) return Promise.resolve(false);
    if (record.key === currentKey) return Promise.resolve(false);
    if (!store.isDirty()) return Promise.resolve(applyWithFeedback(record));

    return TL.ui.dialog({
      title: '恢复草稿前，先处理当前的改动',
      content: [
        TL.h('p', { class: 'dialog-text' },
          '当前项目有尚未保存的修改，恢复「' + (record.title || '未命名项目') + '」会替换编辑区里的内容。'),
        TL.h('p', { class: 'dialog-hint' },
          '可以先把当前内容存为草稿，之后再从草稿列表恢复它。')
      ],
      actions: [
        { label: '取消', value: 'cancel' },
        { label: '直接恢复', value: 'discard' },
        { label: '先存为草稿再恢复', value: 'save', primary: true }
      ],
      dismissValue: 'cancel'
    }).then(function (choice) {
      if (choice === 'save') {
        // 当前若已绑定草稿（临时或已保存）就更新那一条；若还没绑定就新建一条
        return saveCurrentForSwitch().then(function (saved) {
          if (!saved) {
            TL.ui.toast('当前改动保存失败，已取消恢复', 'warn');
            return false;
          }
          return applyWithFeedback(record);
        });
      }
      if (choice === 'discard') {
        // 直接恢复：当前若只是临时自动草稿，这份改动就被放弃了，删掉它；
        // 当前若是已保存草稿，它还在列表里，不动。
        return dropTemp().then(function () { return applyWithFeedback(record); });
      }
      return false;
    });
  }

  function applyWithFeedback(record) {
    applyRecord(record);
    var missing = missingCount();
    TL.ui.toast('已恢复草稿「' + (record.title || '未命名项目') + '」' +
      (missing ? '；' + missing + ' 个素材需要重新关联' : ''), missing ? 'warn' : '');
    return true;
  }

  /**
   * 删除一条草稿。返回 Promise<boolean>。
   * 删除当前草稿：编辑区内容保留，但解除绑定并标记为未保存，且不立刻自动写回。
   * 调用方若还要刷新列表，等这个 Promise 完成后再读库即可。
   */
  function remove(record) {
    if (!record) return Promise.resolve(false);
    var isCurrent = record.key === currentKey;
    if (isCurrent) {
      // 先解绑并停掉自动写，再删：否则删除后的重绘可能触发一次新的自动写。
      cancelPending();
      currentKey = null;
      suppressAuto = true;
    }
    deletedKeys[record.key] = true;
    // 与写队列串行：等排队的旧写完成后再删，删完再确认一次不在了，避免被旧快照复活。
    var task = writing.then(function () {
      return TL.draft.remove(record.key).then(function () { return TL.draft.get(record.key); })
        .then(function (left) {
          if (!left) return true;
          return TL.draft.remove(record.key).then(function () { return true; });
        });
    });
    writing = task.catch(function () { return null; });
    return task.catch(function () { return false; }).then(function (ok) {
      if (isCurrent) store.markUnsaved();
      TL.ui.toast('已删除草稿「' + (record.title || '未命名项目') + '」' +
        (isCurrent ? '；编辑区内容还在，尚未保存' : ''));
      return ok;
    });
  }

  /* ------------------------------------------------------------------ */
  /* 草稿列表界面                                                        */
  /* ------------------------------------------------------------------ */

  function statusOf(rec, isCurrent) {
    if (isCurrent) return rec.manual && !rec.dirty ? '当前 · 已保存草稿' : '当前 · 有未保存的改动';
    if (rec.manual) return rec.dirty ? '有未保存的改动' : '已保存草稿';
    return '自动草稿（临时）';
  }

  function formatWhen(iso) {
    if (!iso) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return (date.getMonth() + 1) + '-' + date.getDate() + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  function renderList(box) {
    var body = box.querySelector('.drafts-body');
    if (!body) return;
    var seq = (box.__tlRenderSeq = (box.__tlRenderSeq || 0) + 1);
    TL.draft.list().then(function (records) {
      // 弹窗已经关了、或已经有更新的一次刷新在先，就别用旧数据覆盖
      if (!document.body.contains(box) || seq !== box.__tlRenderSeq) return;
      TL.clear(body);
      if (!records.length) {
        body.appendChild(TL.h('div', { class: 'drafts-empty' },
          '还没有保存过草稿。点「保存当前为草稿」把现在的项目存进这里；改动后也会自动留一份临时草稿，用来在崩溃或误关页面后恢复。'));
        return;
      }
      var list = TL.h('ul', { class: 'drafts-list' });
      records.forEach(function (rec) {
        var isCurrent = rec.key === currentKey;
        var title = rec.title || '未命名项目';
        var metaParts = ['最后修改 ' + formatWhen(rec.updatedAt)];
        if (rec.manual && rec.savedAt) {
          metaParts.push((rec.savedKind === 'file' ? '上次存为文件 ' : '上次存为草稿 ') + formatWhen(rec.savedAt));
        }
        if (rec.fileName) metaParts.push(rec.fileName);
        var restoreBtn = TL.h('button', {
          class: 'btn btn-small', type: 'button', disabled: isCurrent,
          title: isCurrent ? '当前正在编辑这份草稿' : '恢复这份草稿到编辑区',
          onclick: function () { handleRestore(rec, box); }
        }, '恢复');
        var deleteBtn = TL.h('button', {
          class: 'btn btn-small btn-danger', type: 'button',
          onclick: function () { handleDelete(rec, box); }
        }, '删除');
        list.appendChild(TL.h('li', {
          class: 'draft-item' + (isCurrent ? ' is-current' : '') +
            (rec.manual ? ' is-manual' : ' is-temp'),
          'data-draft-key': rec.key
        }, [
          TL.h('div', { class: 'draft-main' }, [
            TL.h('div', { class: 'draft-head' }, [
              TL.h('span', { class: 'draft-title' }, title),
              TL.h('span', { class: 'draft-badge' + (rec.manual ? ' is-manual' : ' is-temp') },
                statusOf(rec, isCurrent))
            ]),
            TL.h('div', { class: 'draft-meta' }, metaParts.join(' · '))
          ]),
          TL.h('div', { class: 'draft-actions' }, [restoreBtn, deleteBtn])
        ]));
      });
      body.appendChild(list);
      body.appendChild(TL.h('p', { class: 'dialog-hint drafts-foot' },
        '草稿只存文字和结构（不含图片 / 视频 / 音频本身），只保存在这个浏览器里；恢复后缺失的素材需要重新关联。'));
    });
  }

  function refreshList(box) {
    if (!box || !document.body.contains(box)) return;
    // 刚点了保存：让按钮反馈一下再刷新
    var status = box.querySelector('.drafts-status');
    if (status) status.textContent = '草稿已保存于 ' + TL.formatTime(nowIso());
    renderList(box);
  }

  function handleRestore(rec, box) {
    restore(rec).then(function (ok) {
      if (!ok) return;
      if (document.body.contains(box) && box.__tlClose) box.__tlClose('restored');
      else renderList(box);
    });
  }

  function handleDelete(rec, box) {
    var isCurrent = rec.key === currentKey;
    var title = rec.title || '未命名项目';
    var detail = TL.h('div', { class: 'drafts-confirm-detail' }, [
      TL.h('p', { class: 'dialog-text' }, '「' + title + '」的草稿会被永久删除，无法恢复。'),
      TL.h('p', { class: 'dialog-hint' }, isCurrent
        ? '这是当前正在编辑的草稿：编辑区里的内容不会丢，但会变成「尚未保存」；在你继续修改之前，不会自动重新生成草稿。'
        : '其它草稿和当前编辑区的内容不受影响。')
    ]);
    return TL.ui.dialog({
      title: '删除这份草稿？',
      content: detail,
      actions: [
        { label: '取消', value: false },
        { label: '删除草稿', value: true, danger: true }
      ],
      dismissValue: false
    }).then(function (ok) {
      if (!ok) return null;
      return remove(rec).then(function () {
        // 删除确认框关掉后，把焦点还给草稿列表里的「关闭」按钮，方便键盘继续操作
        if (document.body.contains(box)) {
          var closeBtn = box.querySelector('.dialog-actions .btn');
          if (closeBtn) { try { closeBtn.focus(); } catch (err) { /* 忽略 */ } }
          renderList(box);
        }
        return null;
      });
    });
  }

  /** 打开草稿列表弹窗。返回 Promise，关闭时 resolve。 */
  function openList() {
    if (listBox) return Promise.resolve();
    var content = TL.h('div', { class: 'drafts-wrap' }, [
      TL.h('div', { class: 'drafts-top' }, [
        TL.h('p', { class: 'dialog-hint drafts-lead' },
          '草稿存在这个浏览器里，不生成 zip 文件。同一项目只保留一份草稿；主动保存后它会一直留着，直到你删除它。'),
        TL.h('button', {
          class: 'btn btn-primary', type: 'button', 'data-action': 'save-draft',
          title: '把当前项目立刻存成草稿（不打包、不下载）',
          onclick: function () { saveManual(); }
        }, '保存当前为草稿')
      ]),
      TL.h('div', { class: 'drafts-status', role: 'status', 'aria-live': 'polite' }),
      TL.h('div', { class: 'drafts-body' }, '正在读取草稿…')
    ]);

    return TL.ui.dialog({
      title: '草稿',
      className: 'dialog-drafts',
      wide: true,
      content: content,
      actions: [{ label: '关闭', value: null }],
      dismissValue: null,
      onOpen: function (box, close) {
        listBox = box;
        box.__tlClose = close;
        renderList(box);
      }
    }).then(function (value) {
      listBox = null;
      return value;
    });
  }

  TL.drafts = {
    init: init,
    schedule: schedule,
    flush: flush,
    cancelPending: cancelPending,
    saveManual: saveManual,
    write: write,
    restore: restore,
    remove: remove,
    restoreOnStart: restoreOnStart,
    afterFileSave: afterFileSave,
    abandonCurrent: abandonCurrent,
    resetSession: resetSession,
    dropTemp: dropTemp,
    settled: settled,
    currentIsTemp: currentIsTemp,
    openList: openList,
    refreshList: refreshList,
    get currentKey() { return currentKey; },
    get suppressAuto() { return suppressAuto; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
