import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export type DraftSavedKind = 'draft' | 'file' | '';

export interface DraftRecord {
  key: string;
  title: string;
  fileName: string;
  json: string;
  createdAt: string;
  updatedAt: string;
  savedAt: string;
  savedKind: DraftSavedKind;
  manual: boolean;
  dirty: boolean;
  fileHandle: FileSystemFileHandle | null;
  baseJson: string;
  baseAt: string;
}

export interface DraftRecordInput {
  key: string;
  title?: string;
  fileName?: string;
  json?: string;
  createdAt?: string;
  updatedAt?: string;
  savedAt?: string;
  savedKind?: DraftSavedKind;
  manual?: boolean;
  dirty?: boolean;
  fileHandle?: FileSystemFileHandle | null;
  baseJson?: string;
  baseAt?: string;
}

export interface DraftBackupRecord {
  key: 'latest';
  at: string;
  fileName: string;
  handle: FileSystemFileHandle | null;
  bytes: Uint8Array;
  previousRecord: DraftRecord | null;
  previousKey: string;
}

export interface DraftBackupInput {
  at?: string;
  fileName?: string;
  handle?: FileSystemFileHandle | null;
  bytes?: Uint8Array | ArrayBuffer | ArrayBufferView | null;
  previousRecord?: DraftRecordInput | DraftRecord | null;
  previousKey?: string;
}

export interface DraftDbApi {
  available(): boolean;
  readonly muted: boolean;
  setMuted(on: boolean): void;
  newKey(): string;
  put(record: DraftRecordInput | DraftRecord): Promise<boolean>;
  get(key: string): Promise<DraftRecord | null>;
  list(): Promise<DraftRecord[]>;
  remove(key: string): Promise<boolean>;
  clearAll(): Promise<boolean>;
  putBackup(entry: DraftBackupInput): Promise<boolean>;
  getBackup(): Promise<DraftBackupRecord | null>;
  clearBackup(): Promise<boolean>;
}

interface DraftDbSchema extends DBSchema {
  drafts: {
    key: string;
    value: DraftRecord;
  };
}

interface BackupDbSchema extends DBSchema {
  backups: {
    key: string;
    value: DraftBackupRecord;
  };
}

const DB_NAME = 'timeline-edit';
const DB_VERSION = 1;
const DRAFT_STORE = 'drafts';

/* 写回本地前的备份单独放一个库：不改变草稿库的版本，与旧版 v1 保持兼容 */
const BACKUP_DB_NAME = 'timeline-edit-backups';
const BACKUP_DB_VERSION = 1;
const BACKUP_STORE = 'backups';
const BACKUP_KEY = 'latest' as const;

const MUTE_KEY = 'timeline-edit.draft.muted';

function isIndexedDbAvailable(): boolean {
  try {
    return typeof globalThis.indexedDB !== 'undefined' && globalThis.indexedDB !== null;
  } catch {
    return false;
  }
}

function toUint8Array(input: unknown): Uint8Array {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return new Uint8Array(0);
}

/**
 * 把库里的记录整理成 v4 当前格式。
 * 旧版记录（以文件名 / 标题为键、没有 manual 字段）按「临时自动草稿」对待，确保升级不丢内容。
 */
export function normalizeDraftRecord(raw: unknown): DraftRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.key !== 'string' || !r.key) return null;

  const updatedAt =
    typeof r.updatedAt === 'string' && r.updatedAt
      ? r.updatedAt
      : new Date(0).toISOString();
  const manual = r.manual === true;
  const rawKind = r.savedKind;
  const savedKind: DraftSavedKind =
    manual && (rawKind === 'file' || rawKind === 'draft') ? rawKind : '';

  return {
    key: r.key,
    title: typeof r.title === 'string' && r.title ? r.title : '未命名项目',
    fileName: typeof r.fileName === 'string' ? r.fileName : '',
    json: typeof r.json === 'string' ? r.json : '',
    createdAt: typeof r.createdAt === 'string' && r.createdAt ? r.createdAt : updatedAt,
    updatedAt,
    savedAt: manual && typeof r.savedAt === 'string' ? r.savedAt : '',
    savedKind,
    manual,
    dirty: typeof r.dirty === 'boolean' ? r.dirty : true,
    fileHandle: (r.fileHandle as FileSystemFileHandle | null | undefined) ?? null,
    baseJson: typeof r.baseJson === 'string' ? r.baseJson : '',
    baseAt: typeof r.baseAt === 'string' ? r.baseAt : '',
  };
}

function normalizeBackupRecord(raw: unknown): DraftBackupRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  return {
    key: BACKUP_KEY,
    at: typeof r.at === 'string' && r.at ? r.at : new Date(0).toISOString(),
    fileName: typeof r.fileName === 'string' ? r.fileName : '',
    handle: (r.handle as FileSystemFileHandle | null | undefined) ?? null,
    bytes: toUint8Array(r.bytes),
    previousRecord: normalizeDraftRecord(r.previousRecord),
    previousKey: typeof r.previousKey === 'string' ? r.previousKey : '',
  };
}

/** 创建稳定草稿 ID（不再由标题或文件名派生） */
export function newDraftKey(): string {
  return `dr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 创建基于 IndexedDB（idb）的草稿与写回前备份存储实例。
 * IndexedDB 不可用或抛错时静默降级：仅首次 console.warn，读返 null / []，写返 false。
 */
export function createDraftDb(): DraftDbApi {
  let warned = false;
  let mutedMemory = false;
  let draftDbPromise: Promise<IDBPDatabase<DraftDbSchema>> | null = null;
  let backupDbPromise: Promise<IDBPDatabase<BackupDbSchema>> | null = null;

  function warnOnce(err: unknown): void {
    if (warned) return;
    warned = true;
    const msg = err instanceof Error ? err.message : String(err ?? '未知错误');
    console.warn('自动草稿不可用，改动只留在内存里：', msg);
  }

  function isMuted(): boolean {
    try {
      return globalThis.sessionStorage.getItem(MUTE_KEY) === '1';
    } catch {
      return mutedMemory;
    }
  }

  function setMuted(on: boolean): void {
    mutedMemory = Boolean(on);
    try {
      if (on) globalThis.sessionStorage.setItem(MUTE_KEY, '1');
      else globalThis.sessionStorage.removeItem(MUTE_KEY);
    } catch {
      // 隐私模式：只记在内存里
    }
  }

  function getDraftDb(): Promise<IDBPDatabase<DraftDbSchema>> {
    if (!draftDbPromise) {
      const opening = openDB<DraftDbSchema>(DB_NAME, DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains(DRAFT_STORE)) {
            db.createObjectStore(DRAFT_STORE, { keyPath: 'key' });
          }
        },
        blocked() {
          // 让外层 catch 走静默降级
        },
        blocking() {
          draftDbPromise?.then((db) => db.close()).catch(() => {});
          draftDbPromise = null;
        },
        terminated() {
          draftDbPromise = null;
        },
      }).catch((err) => {
        draftDbPromise = null;
        throw err;
      });
      draftDbPromise = opening;
    }
    return draftDbPromise;
  }

  function getBackupDb(): Promise<IDBPDatabase<BackupDbSchema>> {
    if (!backupDbPromise) {
      const opening = openDB<BackupDbSchema>(BACKUP_DB_NAME, BACKUP_DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains(BACKUP_STORE)) {
            db.createObjectStore(BACKUP_STORE, { keyPath: 'key' });
          }
        },
        blocking() {
          backupDbPromise?.then((db) => db.close()).catch(() => {});
          backupDbPromise = null;
        },
        terminated() {
          backupDbPromise = null;
        },
      }).catch((err) => {
        backupDbPromise = null;
        throw err;
      });
      backupDbPromise = opening;
    }
    return backupDbPromise;
  }

  async function put(record: DraftRecordInput | DraftRecord): Promise<boolean> {
    if (!isIndexedDbAvailable()) return false;
    const clean = normalizeDraftRecord(record);
    if (!clean) return false;
    try {
      const db = await getDraftDb();
      await db.put(DRAFT_STORE, clean);
      return true;
    } catch (err) {
      warnOnce(err);
      return false;
    }
  }

  async function get(key: string): Promise<DraftRecord | null> {
    if (!isIndexedDbAvailable() || !key) return null;
    try {
      const db = await getDraftDb();
      const raw = await db.get(DRAFT_STORE, key);
      return normalizeDraftRecord(raw);
    } catch (err) {
      warnOnce(err);
      return null;
    }
  }

  async function list(): Promise<DraftRecord[]> {
    if (!isIndexedDbAvailable()) return [];
    try {
      const db = await getDraftDb();
      const rawList = await db.getAll(DRAFT_STORE);
      const out: DraftRecord[] = [];
      for (const item of rawList) {
        const clean = normalizeDraftRecord(item);
        if (clean) out.push(clean);
      }
      out.sort((a, b) => {
        const byTime = b.updatedAt.localeCompare(a.updatedAt);
        if (byTime !== 0) return byTime;
        return b.createdAt.localeCompare(a.createdAt);
      });
      return out;
    } catch (err) {
      warnOnce(err);
      return [];
    }
  }

  async function remove(key: string): Promise<boolean> {
    if (!isIndexedDbAvailable() || !key) return false;
    try {
      const db = await getDraftDb();
      await db.delete(DRAFT_STORE, key);
      return true;
    } catch (err) {
      warnOnce(err);
      return false;
    }
  }

  async function clearAll(): Promise<boolean> {
    if (!isIndexedDbAvailable()) return false;
    try {
      const db = await getDraftDb();
      await db.clear(DRAFT_STORE);
      return true;
    } catch (err) {
      warnOnce(err);
      return false;
    }
  }

  async function putBackup(entry: DraftBackupInput): Promise<boolean> {
    if (!isIndexedDbAvailable() || !entry) return false;
    const clean: DraftBackupRecord = {
      key: BACKUP_KEY,
      at: typeof entry.at === 'string' && entry.at ? entry.at : new Date().toISOString(),
      fileName: typeof entry.fileName === 'string' ? entry.fileName : '',
      handle: entry.handle ?? null,
      bytes: toUint8Array(entry.bytes),
      previousRecord: normalizeDraftRecord(entry.previousRecord),
      previousKey: typeof entry.previousKey === 'string' ? entry.previousKey : '',
    };
    try {
      const db = await getBackupDb();
      await db.put(BACKUP_STORE, clean);
      return true;
    } catch (err) {
      warnOnce(err);
      return false;
    }
  }

  async function getBackup(): Promise<DraftBackupRecord | null> {
    if (!isIndexedDbAvailable()) return null;
    try {
      const db = await getBackupDb();
      const raw = await db.get(BACKUP_STORE, BACKUP_KEY);
      return normalizeBackupRecord(raw);
    } catch (err) {
      warnOnce(err);
      return null;
    }
  }

  async function clearBackup(): Promise<boolean> {
    if (!isIndexedDbAvailable()) return false;
    try {
      const db = await getBackupDb();
      await db.delete(BACKUP_STORE, BACKUP_KEY);
      return true;
    } catch (err) {
      warnOnce(err);
      return false;
    }
  }

  return {
    available: isIndexedDbAvailable,
    get muted(): boolean {
      return isMuted();
    },
    setMuted,
    newKey: newDraftKey,
    put,
    get,
    list,
    remove,
    clearAll,
    putBackup,
    getBackup,
    clearBackup,
  };
}

export const draftDb: DraftDbApi = createDraftDb();
