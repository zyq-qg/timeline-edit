/* 自动草稿：把未保存的改动写进浏览器本地存储，崩溃或误关页面后还能找回来。
 *
 * 存的是「项目的 JSON」，不存素材字节——素材动辄几十 MB，塞进 IndexedDB 会把
 * 浏览器拖死。恢复之后图片 / 视频仍按「未关联」处理，但文件名和说明都还在，
 * 右侧面板的「重新关联缺失素材」照常可用。
 *
 * 规则很简单：**草稿存在 == 有未保存的改动**。
 * 保存成功后立刻删掉草稿，所以启动时只要看到草稿就一定值得问一句。
 *
 * file:// 下 Chrome / Edge 的 IndexedDB 可用且跨刷新持久（实测见 UX.md §4）。
 * 隐私模式或策略禁用时会静默降级：所有方法变成空操作，其余功能不受影响。
 */
(function (global) {
  'use strict';

  var TL = global.TL = global.TL || {};

  var DB_NAME = 'timeline-edit';
  var DB_VERSION = 1;
  var STORE = 'drafts';
  /** 「本次会话不再提示」存在 sessionStorage 里：
   *  同一标签页刷新后仍然生效，关掉标签页就自动清空——正好是「本次会话」的意思。
   *  隐私模式下 sessionStorage 可能抛异常，那时退回内存变量。 */
  var MUTE_KEY = 'timeline-edit.draft.muted';
  var mutedMemory = false;
  /** 已经警告过存储不可用，别重复刷控制台 */
  var warned = false;
  /** 最近一次写草稿用的键：保存后要按它删，避免项目名和文件名不一致时删错 */
  var lastKey = '';

  function available() {
    return typeof global.indexedDB !== 'undefined' && global.indexedDB !== null;
  }

  function isMuted() {
    try {
      return global.sessionStorage.getItem(MUTE_KEY) === '1';
    } catch (err) {
      return mutedMemory;
    }
  }

  function setMuted(on) {
    mutedMemory = !!on;
    try {
      if (on) global.sessionStorage.setItem(MUTE_KEY, '1');
      else global.sessionStorage.removeItem(MUTE_KEY);
    } catch (err) { /* 隐私模式：只记在内存里 */ }
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      var request;
      try {
        request = global.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        reject(err);
        return;
      }
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'key' });
        }
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error('打不开本地存储')); };
      request.onblocked = function () { reject(new Error('本地存储被其它标签页占用')); };
    });
  }

  /** 在一个事务里跑 fn(store)，事务完成后 resolve */
  function withStore(mode, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx;
        try {
          tx = db.transaction(STORE, mode);
        } catch (err) {
          reject(err);
          return;
        }
        var result;
        tx.oncomplete = function () { resolve(result); };
        tx.onerror = function () { reject(tx.error || new Error('本地存储写入失败')); };
        tx.onabort = function () { reject(tx.error || new Error('本地存储事务被中断')); };
        try {
          result = fn(tx.objectStore(STORE));
        } catch (err) {
          reject(err);
        }
      });
    });
  }

  function degrade(err) {
    if (!warned) {
      warned = true;
      console.warn('自动草稿不可用，改动只留在内存里：', err && err.message);
    }
    return null;
  }

  /** 草稿的键：优先用项目文件路径，其次项目名，最后给一个默认值 */
  function keyOf(store) {
    var fileName = (TL.fsio && TL.fsio.fileName) || '';
    var title = (store.project.meta && store.project.meta.title) || '';
    return fileName || title || '未命名项目';
  }

  /**
   * 写一份草稿。返回 Promise<boolean>。
   * 只写 JSON，不含素材字节。
   */
  function save(store) {
    if (!available()) return Promise.resolve(false);
    var project = store.project;
    var record = {
      key: keyOf(store),
      json: store.serialize(),
      title: project.meta.title || '未命名项目',
      fileName: (TL.fsio && TL.fsio.fileName) || '',
      savedAt: store.lastSavedAt || '',
      updatedAt: new Date().toISOString()
    };
    lastKey = record.key;
    return withStore('readwrite', function (objectStore) {
      objectStore.put(record);
      return true;
    }).catch(degrade);
  }

  /** 保存成功后调用：把「刚才写的那份」和「当前这个项目对应的」都删掉 */
  function discardCurrent(store) {
    var keys = [];
    if (lastKey) keys.push(lastKey);
    var now = store ? keyOf(store) : '';
    if (now && keys.indexOf(now) < 0) keys.push(now);
    lastKey = '';
    return Promise.all(keys.map(discard)).then(function () { return keys.length > 0; });
  }

  /** 删掉某个键的草稿（保存成功后调用） */
  function discard(key) {
    if (!available()) return Promise.resolve(false);
    return withStore('readwrite', function (objectStore) {
      objectStore.delete(key);
      return true;
    }).catch(degrade);
  }

  /** 读一份草稿；没有时返回 null */
  function read(key) {
    if (!available()) return Promise.resolve(null);
    return withStore('readonly', function (objectStore) {
      var request = objectStore.get(key);
      var box = {};
      request.onsuccess = function () { box.value = request.result || null; };
      return box;
    }).then(function (box) {
      return (box && box.value) || null;
    }).catch(degrade);
  }

  /** 读出全部草稿，按最后修改时间倒序 */
  function list() {
    if (!available()) return Promise.resolve([]);
    return withStore('readonly', function (objectStore) {
      var request = objectStore.getAll();
      var box = { value: [] };
      request.onsuccess = function () { box.value = request.result || []; };
      return box;
    }).then(function (box) {
      var all = (box && box.value) || [];
      return all.sort(function (a, b) {
        return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      });
    }).catch(function (err) {
      degrade(err);
      return [];
    });
  }

  /** 清空所有草稿（新建项目时用，避免把别的项目也删掉时误伤） */
  function clearAll() {
    if (!available()) return Promise.resolve(false);
    return withStore('readwrite', function (objectStore) {
      objectStore.clear();
      return true;
    }).catch(degrade);
  }

  TL.draft = {
    save: save,
    read: read,
    list: list,
    discard: discard,
    discardCurrent: discardCurrent,
    clearAll: clearAll,
    keyOf: keyOf,
    available: available,
    get muted() { return isMuted(); },
    setMuted: setMuted
  };
})(typeof window !== 'undefined' ? window : globalThis);
