/* 草稿存储：把项目 JSON 写进浏览器本地存储（IndexedDB），崩溃或误关页面后能找回来。
 *
 * 这里只管「存、取、删」；什么时候写、写哪一条、怎么恢复，都由 js/drafts.js 决定。
 *
 * 每条草稿用稳定的 ID（key）做主键，改项目名、改文件名、另存为都不会换键——
 * 旧版本拿「文件名 || 项目名」当主键，改一次标题就多出一条永远删不掉的旧记录，
 * 保存时按 lastKey 只删得掉最近的那一条，这是 v0.6 修掉的 bug。
 *
 * 记录字段：
 *   key        稳定 ID
 *   title      项目名（列表显示用）
 *   fileName   最近关联的 zip 文件名，可空
 *   json       项目 JSON（只含文字、结构、素材记录，不含素材字节）
 *   createdAt  创建时间
 *   updatedAt  最后一次写入（自动或手动）
 *   savedAt    最后一次主动保存的时间
 *   savedKind  主动保存的方式：'draft' 存草稿 / 'file' 存了 zip / '' 没有
 *   manual     是否被用户主动保存过（true 的草稿常驻列表，不自动删除）
 *   dirty      自最后一次主动保存以来是否有改动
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

  /** 新的草稿 ID（稳定，不再由标题或文件名派生） */
  function newKey() {
    return 'dr_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  /**
   * 把库里的记录整理成当前格式。
   * 旧版记录（以文件名 / 标题为键、没有 manual 字段）按「临时自动草稿」对待：
   * 它们仍然可以在列表里看到、恢复、删除，不会因为升级而丢失。
   */
  function normalizeRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.key !== 'string' || !raw.key) return null;
    var updatedAt = typeof raw.updatedAt === 'string' && raw.updatedAt
      ? raw.updatedAt : new Date(0).toISOString();
    var manual = raw.manual === true;
    var savedKind = raw.savedKind === 'file' || raw.savedKind === 'draft' ? raw.savedKind : '';
    return {
      key: raw.key,
      title: typeof raw.title === 'string' && raw.title ? raw.title : '未命名项目',
      fileName: typeof raw.fileName === 'string' ? raw.fileName : '',
      json: typeof raw.json === 'string' ? raw.json : '',
      createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : updatedAt,
      updatedAt: updatedAt,
      savedAt: manual && typeof raw.savedAt === 'string' ? raw.savedAt : '',
      savedKind: manual ? savedKind : '',
      manual: manual,
      dirty: typeof raw.dirty === 'boolean' ? raw.dirty : true
    };
  }

  /**
   * 写入一条草稿（同 key 覆盖）。返回 Promise<boolean>。
   * 只写 JSON，不含素材字节。
   */
  function put(record) {
    if (!available()) return Promise.resolve(false);
    var clean = normalizeRecord(record);
    if (!clean) return Promise.resolve(false);
    return withStore('readwrite', function (objectStore) {
      objectStore.put(clean);
      return true;
    }).catch(degrade);
  }

  /** 删除一条草稿。返回 Promise<boolean>。 */
  function remove(key) {
    if (!available() || !key) return Promise.resolve(false);
    return withStore('readwrite', function (objectStore) {
      objectStore.delete(key);
      return true;
    }).catch(degrade);
  }

  /** 读一条草稿；没有时返回 null */
  function get(key) {
    if (!available() || !key) return Promise.resolve(null);
    return withStore('readonly', function (objectStore) {
      var request = objectStore.get(key);
      var box = {};
      request.onsuccess = function () { box.value = request.result || null; };
      return box;
    }).then(function (box) {
      return normalizeRecord(box && box.value);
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
      return all.map(normalizeRecord).filter(Boolean).sort(function (a, b) {
        var byTime = String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
        if (byTime) return byTime;
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });
    }).catch(function (err) {
      degrade(err);
      return [];
    });
  }

  /** 清空所有草稿（测试与彻底重置时用） */
  function clearAll() {
    if (!available()) return Promise.resolve(false);
    return withStore('readwrite', function (objectStore) {
      objectStore.clear();
      return true;
    }).catch(degrade);
  }

  TL.draft = {
    put: put,
    get: get,
    read: get,
    remove: remove,
    discard: remove,
    list: list,
    clearAll: clearAll,
    newKey: newKey,
    available: available,
    get muted() { return isMuted(); },
    setMuted: setMuted
  };
})(typeof window !== 'undefined' ? window : globalThis);
