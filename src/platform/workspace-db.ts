/**
 * 应用级只读启动缓存（IndexedDB）：
 * 1. `timeline-edit-workspace`：保存已绑定的应用根目录句柄与上次读取成功的 settingsJson 快照。
 * 2. `timeline-edit-font-cache`：保存已上传字体的二进制缓存，供重新授权前快速恢复自定义字体显示。
 *
 * 真正生效的配置与字体仍以应用根目录下的 `settings.json` 与 `fonts/` 为准；
 * 当 IndexedDB 不可用（隐私模式、受限沙箱等）时静默降级到内存存储。
 */

export const WORKSPACE_DB_NAME = 'timeline-edit-workspace';
export const WORKSPACE_DB_VERSION = 1;
const WORKSPACE_STORE = 'kv';

export const FONT_CACHE_DB_NAME = 'timeline-edit-font-cache';
export const FONT_CACHE_DB_VERSION = 1;
const FONT_CACHE_STORE = 'fonts';

export interface WorkspaceSnapshot {
  handle: FileSystemDirectoryHandle | null;
  settingsJson: string | null;
  savedAt: string | null;
}

export interface CachedFontRecord {
  id: string;
  bytes: Uint8Array;
  hash: string;
  format: string;
  name: string;
}

interface StoredKvEntry {
  key: string;
  value: unknown;
}

interface StoredHandleValue {
  handle?: FileSystemDirectoryHandle | null;
}

interface StoredSettingsValue {
  settingsJson?: unknown;
  settings?: unknown;
  savedAt?: unknown;
}

interface StoredFontRecord {
  id: string;
  bytes: Uint8Array | ArrayBuffer;
  hash?: string;
  format?: string;
  name?: string;
}

// 内存降级存储
const memWorkspace = new Map<string, unknown>();
const memFonts = new Map<string, CachedFontRecord>();

let workspaceDbPromise: Promise<IDBDatabase> | null = null;
let fontCacheDbPromise: Promise<IDBDatabase> | null = null;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openWorkspaceDb(): Promise<IDBDatabase> {
  if (workspaceDbPromise) return workspaceDbPromise;
  workspaceDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (!hasIndexedDb()) {
      reject(new Error('IndexedDB 不可用'));
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(WORKSPACE_DB_NAME, WORKSPACE_DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(WORKSPACE_STORE)) {
        db.createObjectStore(WORKSPACE_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        workspaceDbPromise = null;
      };
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          /* 忽略关闭异常 */
        }
        workspaceDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      workspaceDbPromise = null;
      reject(req.error ?? new Error('打开工作空间缓存失败'));
    };
  });
  return workspaceDbPromise;
}

function openFontCacheDb(): Promise<IDBDatabase> {
  if (fontCacheDbPromise) return fontCacheDbPromise;
  fontCacheDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (!hasIndexedDb()) {
      reject(new Error('IndexedDB 不可用'));
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(FONT_CACHE_DB_NAME, FONT_CACHE_DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FONT_CACHE_STORE)) {
        db.createObjectStore(FONT_CACHE_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        fontCacheDbPromise = null;
      };
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          /* 忽略关闭异常 */
        }
        fontCacheDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      fontCacheDbPromise = null;
      reject(req.error ?? new Error('打开字体缓存失败'));
    };
  });
  return fontCacheDbPromise;
}

async function kvGet(key: string): Promise<unknown> {
  try {
    const db = await openWorkspaceDb();
    return await new Promise<unknown>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(WORKSPACE_STORE, 'readonly');
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      let result: unknown = null;
      const req = tx.objectStore(WORKSPACE_STORE).get(key);
      req.onsuccess = () => {
        const entry = req.result as StoredKvEntry | undefined;
        result = entry ? entry.value : null;
      };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error('读取工作空间缓存失败'));
    });
  } catch {
    return memWorkspace.has(key) ? memWorkspace.get(key) : null;
  }
}

async function kvSet(key: string, value: unknown): Promise<boolean> {
  memWorkspace.set(key, value);
  try {
    const db = await openWorkspaceDb();
    return await new Promise<boolean>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(WORKSPACE_STORE, 'readwrite');
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      const entry: StoredKvEntry = { key, value };
      tx.objectStore(WORKSPACE_STORE).put(entry);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error ?? new Error('写入工作空间缓存失败'));
      tx.onabort = () => reject(tx.error ?? new Error('写入工作空间缓存被中断'));
    });
  } catch {
    return false;
  }
}

function toUint8Array(raw: Uint8Array | ArrayBuffer | null | undefined): Uint8Array | null {
  if (!raw) return null;
  if (raw instanceof Uint8Array) return new Uint8Array(raw);
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw.slice(0));
  return null;
}

function toCachedFontRecord(raw: StoredFontRecord | null | undefined): CachedFontRecord | null {
  if (!raw || typeof raw.id !== 'string' || !raw.id) return null;
  const bytes = toUint8Array(raw.bytes);
  if (!bytes) return null;
  return {
    id: raw.id,
    bytes,
    hash: typeof raw.hash === 'string' ? raw.hash : '',
    format: typeof raw.format === 'string' ? raw.format : '',
    name: typeof raw.name === 'string' ? raw.name : raw.id,
  };
}

/** 读取已绑定的根目录句柄与上次成功读取的 settingsJson 快照 */
export async function loadWorkspaceSnapshot(): Promise<WorkspaceSnapshot> {
  const [rootRaw, cacheRaw] = await Promise.all([kvGet('root'), kvGet('cache')]);

  let handle: FileSystemDirectoryHandle | null = null;
  if (rootRaw && typeof rootRaw === 'object') {
    const candidate = (rootRaw as StoredHandleValue).handle;
    if (candidate && typeof candidate === 'object') {
      handle = candidate;
    }
  }

  let settingsJson: string | null = null;
  let savedAt: string | null = null;
  if (cacheRaw && typeof cacheRaw === 'object') {
    const cache = cacheRaw as StoredSettingsValue;
    if (typeof cache.settingsJson === 'string') {
      settingsJson = cache.settingsJson;
    } else if (cache.settings && typeof cache.settings === 'object') {
      // 兼容旧版缓存直接存对象的情况
      try {
        settingsJson = JSON.stringify(cache.settings);
      } catch {
        settingsJson = null;
      }
    }
    if (typeof cache.savedAt === 'string') {
      savedAt = cache.savedAt;
    }
  }

  return { handle, settingsJson, savedAt };
}

/** 保存已绑定的应用根目录句柄到缓存 */
export async function saveWorkspaceHandle(
  handle: FileSystemDirectoryHandle | null
): Promise<boolean> {
  return kvSet('root', { handle });
}

/** 保存上次成功读取/写入的 settings.json 文本快照到只读启动缓存 */
export async function saveWorkspaceSettingsSnapshot(settingsJson: string): Promise<boolean> {
  return kvSet('cache', {
    settingsJson,
    savedAt: new Date().toISOString(),
  });
}

/** 读取单个字体二进制缓存 */
export async function getCachedFont(id: string): Promise<CachedFontRecord | null> {
  if (!id) return null;
  try {
    const db = await openFontCacheDb();
    const record = await new Promise<StoredFontRecord | null>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(FONT_CACHE_STORE, 'readonly');
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      let out: StoredFontRecord | null = null;
      const req = tx.objectStore(FONT_CACHE_STORE).get(id);
      req.onsuccess = () => {
        out = (req.result as StoredFontRecord | undefined) ?? null;
      };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error ?? new Error('读取字体缓存失败'));
    });
    const parsed = toCachedFontRecord(record);
    if (parsed) return parsed;
  } catch {
    /* 降级到内存缓存 */
  }
  const fallback = memFonts.get(id);
  if (!fallback) return null;
  return {
    ...fallback,
    bytes: new Uint8Array(fallback.bytes),
  };
}

/** 写入单个字体二进制缓存 */
export async function putCachedFont(record: CachedFontRecord): Promise<boolean> {
  const safeCopy: CachedFontRecord = {
    id: record.id,
    bytes: new Uint8Array(record.bytes),
    hash: record.hash,
    format: record.format,
    name: record.name,
  };
  memFonts.set(record.id, safeCopy);

  try {
    const db = await openFontCacheDb();
    return await new Promise<boolean>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(FONT_CACHE_STORE, 'readwrite');
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      const stored: StoredFontRecord = {
        id: safeCopy.id,
        bytes: new Uint8Array(safeCopy.bytes),
        hash: safeCopy.hash,
        format: safeCopy.format,
        name: safeCopy.name,
      };
      tx.objectStore(FONT_CACHE_STORE).put(stored);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error ?? new Error('写入字体缓存失败'));
      tx.onabort = () => reject(tx.error ?? new Error('写入字体缓存被中断'));
    });
  } catch {
    return false;
  }
}

/** 删除单个字体二进制缓存 */
export async function deleteCachedFont(id: string): Promise<boolean> {
  memFonts.delete(id);
  if (!id) return true;
  try {
    const db = await openFontCacheDb();
    return await new Promise<boolean>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(FONT_CACHE_STORE, 'readwrite');
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      tx.objectStore(FONT_CACHE_STORE).delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error ?? new Error('删除字体缓存失败'));
    });
  } catch {
    return false;
  }
}

/** 列出当前字体缓存中的全部记录 */
export async function listCachedFonts(): Promise<CachedFontRecord[]> {
  try {
    const db = await openFontCacheDb();
    const rows = await new Promise<StoredFontRecord[]>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(FONT_CACHE_STORE, 'readonly');
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      let out: StoredFontRecord[] = [];
      const req = tx.objectStore(FONT_CACHE_STORE).getAll();
      req.onsuccess = () => {
        out = Array.isArray(req.result) ? (req.result as StoredFontRecord[]) : [];
      };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error ?? new Error('列出字体缓存失败'));
    });
    const parsed: CachedFontRecord[] = [];
    for (const row of rows) {
      const rec = toCachedFontRecord(row);
      if (rec) parsed.push(rec);
    }
    return parsed;
  } catch {
    return Array.from(memFonts.values(), (rec) => ({
      ...rec,
      bytes: new Uint8Array(rec.bytes),
    }));
  }
}
