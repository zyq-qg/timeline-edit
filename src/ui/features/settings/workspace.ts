import {
  InvalidSettingsError,
  PICKER_ID_WORKSPACE,
  defaultAppSettings,
  normalizeAppSettings,
  parseAppSettingsJson,
  serializeAppSettings,
  type AppSettings,
} from '../../../core/index.ts';
import {
  loadWorkspaceSnapshot,
  saveWorkspaceHandle,
  saveWorkspaceSettingsSnapshot,
} from '../../../platform/workspace-db.ts';
import type { ToastApi } from '../../types.ts';

export type WorkspaceStatus = 'unbound' | 'pending' | 'ready' | 'denied' | 'error';

export type SettingsChangeSource = 'init' | 'cache' | 'root' | 'write';

export type WorkspaceErrorCode =
  | 'NOT_APP_ROOT'
  | 'NO_WORKSPACE'
  | 'DENIED'
  | 'INVALID_SETTINGS'
  | 'UNSUPPORTED'
  | 'IO_ERROR';

export class WorkspaceError extends Error {
  readonly code: WorkspaceErrorCode;

  constructor(code: WorkspaceErrorCode, message: string) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
  }
}

export interface WorkspaceStateSnapshot {
  status: WorkspaceStatus;
  error: string;
  rootName: string;
  fromCache: boolean;
  hasHandle: boolean;
  invalidSettingsFile: boolean;
  settings: AppSettings;
}

export type SettingsMutator = (draft: AppSettings) => boolean | void | Promise<boolean | void>;

export interface WorkspaceManagerOptions {
  toast: ToastApi;
  onSettingsChange?: (settings: AppSettings, source: SettingsChangeSource) => void;
  /** 仅在测试或自定义宿主中覆盖选择器实现 */
  showDirectoryPicker?: (opts: { id: string; mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
}

export interface WorkspaceManager {
  init(): Promise<AppSettings>;
  bindRoot(): Promise<AppSettings>;
  authorize(): Promise<AppSettings>;
  readFromRoot(opts?: { create?: boolean }): Promise<AppSettings>;
  saveSettings(mutatorOrNext: AppSettings | SettingsMutator): Promise<boolean>;
  ensureWritable(opts?: { allowRequest?: boolean; silent?: boolean }): Promise<boolean>;
  ensureFontsDir(dir?: FileSystemDirectoryHandle | null): Promise<FileSystemDirectoryHandle | null>;
  validateRoot(dir: FileSystemDirectoryHandle | null | undefined): Promise<FileSystemDirectoryHandle>;
  subscribe(listener: (state: WorkspaceStateSnapshot) => void): () => void;
  syncBanner(): void;
  getSettings(): AppSettings;
  getHandle(): FileSystemDirectoryHandle | null;
  getState(): WorkspaceStateSnapshot;
  readonly status: WorkspaceStatus;
  readonly error: string;
  readonly fromCache: boolean;
  readonly rootName: string;
  readonly invalidSettingsFile: boolean;
  readonly settings: AppSettings;
  readonly handle: FileSystemDirectoryHandle | null;
}

interface PermissionCapableDirHandle extends FileSystemDirectoryHandle {
  queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

type DirectoryPickerFn = (opts?: {
  id?: string;
  mode?: 'read' | 'readwrite';
}) => Promise<FileSystemDirectoryHandle>;

const DENIED_SAVE_MESSAGE = '未授权访问应用根目录，修改未保存';
const CORRUPT_SAVE_MESSAGE = 'settings.json 格式错误，已保留原文件未覆盖，修改未保存';

function getErrorName(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err) {
    return String((err as { name?: unknown }).name ?? '');
  }
  return '';
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err ?? '未知错误');
}

function cloneSettings(settings: AppSettings): AppSettings {
  return normalizeAppSettings(JSON.parse(JSON.stringify(settings)) as unknown);
}

function getGlobalPicker(): DirectoryPickerFn | null {
  const g = globalThis as unknown as { showDirectoryPicker?: unknown };
  return typeof g.showDirectoryPicker === 'function'
    ? (g.showDirectoryPicker as DirectoryPickerFn)
    : null;
}

async function queryPermission(
  handle: FileSystemDirectoryHandle | null,
  mode: 'read' | 'readwrite'
): Promise<PermissionState> {
  if (!handle) return 'denied';
  const permHandle = handle as PermissionCapableDirHandle;
  if (typeof permHandle.queryPermission !== 'function') {
    // 兼容 OPFS / 不提供权限 API 的目录句柄
    return 'granted';
  }
  try {
    return await permHandle.queryPermission({ mode });
  } catch {
    return 'prompt';
  }
}

async function requestPermission(
  handle: FileSystemDirectoryHandle | null,
  mode: 'read' | 'readwrite'
): Promise<boolean> {
  if (!handle) return false;
  const permHandle = handle as PermissionCapableDirHandle;
  if (typeof permHandle.requestPermission !== 'function') {
    return true;
  }
  try {
    return (await permHandle.requestPermission({ mode })) === 'granted';
  } catch {
    return false;
  }
}

/** 校验所选目录是否为有效的应用根目录（兼容 dist/ 目录与仓库根目录） */
export async function validateRoot(
  dir: FileSystemDirectoryHandle | null | undefined
): Promise<FileSystemDirectoryHandle> {
  if (
    !dir ||
    typeof dir.getFileHandle !== 'function' ||
    typeof dir.getDirectoryHandle !== 'function'
  ) {
    throw new WorkspaceError('NOT_APP_ROOT', '请选择包含 index.html 的应用根目录（或 dist 目录）');
  }
  try {
    await dir.getFileHandle('index.html');
    return dir;
  } catch {
    try {
      const distSub = await dir.getDirectoryHandle('dist');
      await distSub.getFileHandle('index.html');
      return dir;
    } catch {
      throw new WorkspaceError(
        'NOT_APP_ROOT',
        '所选目录中未找到 index.html，请选择正确的应用根目录（仓库根目录或 dist/ 目录）'
      );
    }
  }
}

/** 确保根目录下的 fonts/ 子目录存在 */
export async function ensureFontsDir(
  dir: FileSystemDirectoryHandle | null | undefined
): Promise<FileSystemDirectoryHandle | null> {
  if (!dir || typeof dir.getDirectoryHandle !== 'function') return null;
  try {
    return await dir.getDirectoryHandle('fonts', { create: true });
  } catch {
    return null;
  }
}

/** 创建应用根目录绑定与 settings.json 读写状态机 */
export function createWorkspaceManager(opts: WorkspaceManagerOptions): WorkspaceManager {
  const { toast, onSettingsChange } = opts;

  let handle: FileSystemDirectoryHandle | null = null;
  let settings: AppSettings = defaultAppSettings();
  let status: WorkspaceStatus = 'unbound';
  let error = '';
  let fromCache = false;
  let invalidSettingsFile = false;
  let dismissed = false;
  let lastBannerStatus: WorkspaceStatus = 'unbound';
  let initPromise: Promise<AppSettings> | null = null;
  // 串行化写入队列：避免并发 saveSettings 基于同一份旧快照互相覆盖（如排版角色连续触发 change）
  let saveQueue: Promise<unknown> = Promise.resolve();

  const listeners = new Set<(state: WorkspaceStateSnapshot) => void>();

  // 顶栏下方的 #workspace-banner 控件
  const bannerEl = document.getElementById('workspace-banner');
  const bannerTextEl = document.getElementById('workspace-banner-text');
  const bannerActionBtn = document.getElementById('btn-workspace-action') as HTMLButtonElement | null;
  const bannerDismissBtn = document.getElementById('btn-workspace-dismiss') as HTMLButtonElement | null;

  function getState(): WorkspaceStateSnapshot {
    return {
      status,
      error,
      rootName: handle?.name ?? '',
      fromCache,
      hasHandle: handle !== null,
      invalidSettingsFile,
      settings,
    };
  }

  function syncBanner(): void {
    if (!bannerEl) return;
    if (status === 'ready') {
      bannerEl.hidden = true;
      lastBannerStatus = status;
      return;
    }

    if (status !== lastBannerStatus) {
      dismissed = false;
      lastBannerStatus = status;
    }

    if (dismissed) {
      bannerEl.hidden = true;
      return;
    }

    const namePart = handle?.name ? `「${handle.name}」` : '';
    let message = '';
    let actionLabel = '选择应用根目录';

    switch (status) {
      case 'unbound':
        message = '尚未绑定应用根目录：快捷键、字体与排版设置需要保存到根目录的 settings.json。';
        actionLabel = '选择应用根目录';
        break;
      case 'pending':
        message = `需要重新授权访问应用根目录${namePart}，以读取并保存最新设置。`;
        actionLabel = '重新授权';
        break;
      case 'denied':
        message = `未授权访问应用根目录${namePart}，修改未保存。`;
        actionLabel = '重新授权';
        break;
      case 'error':
        message = error || '无法读取应用根目录，请重新选择或重试。';
        actionLabel = handle ? '重试读取' : '选择应用根目录';
        break;
    }

    bannerEl.hidden = false;
    bannerEl.dataset.status = status;
    if (bannerTextEl) bannerTextEl.textContent = message;
    if (bannerActionBtn) bannerActionBtn.textContent = actionLabel;
  }

  function emit(): void {
    syncBanner();
    const snap = getState();
    for (const listener of Array.from(listeners)) {
      try {
        listener(snap);
      } catch (err) {
        console.warn('[workspace] listener error:', err);
      }
    }
  }

  function applySettings(next: AppSettings, source: SettingsChangeSource): void {
    settings = normalizeAppSettings(next);
    if (onSettingsChange) {
      try {
        onSettingsChange(settings, source);
      } catch (err) {
        console.warn('[workspace] onSettingsChange error:', err);
      }
    }
    emit();
  }

  async function ensurePermission(
    mode: 'read' | 'readwrite',
    allowRequest: boolean
  ): Promise<boolean> {
    if (!handle) return false;
    const current = await queryPermission(handle, mode);
    if (current === 'granted') return true;
    if (!allowRequest) return false;
    return requestPermission(handle, mode);
  }

  async function readSettingsFromDir(dir: FileSystemDirectoryHandle): Promise<AppSettings | null> {
    let fh: FileSystemFileHandle;
    try {
      fh = await dir.getFileHandle('settings.json');
    } catch (err) {
      if (getErrorName(err) === 'NotFoundError') return null;
      throw err;
    }
    const file = await fh.getFile();
    const text = await file.text();
    // 坏 JSON / 顶层非对象会直接抛出 InvalidSettingsError，绝不吞错也不覆盖原文件
    return parseAppSettingsJson(text);
  }

  async function writeSettingsToDir(
    dir: FileSystemDirectoryHandle,
    next: AppSettings
  ): Promise<string> {
    const json = serializeAppSettings(next);
    const fh = await dir.getFileHandle('settings.json', { create: true });
    const writable = await fh.createWritable();
    await writable.write(`${json}\n`);
    await writable.close();
    return json;
  }

  async function readFromRoot(readOpts: { create?: boolean } = {}): Promise<AppSettings> {
    if (!handle) {
      throw new WorkspaceError('NO_WORKSPACE', '尚未绑定应用根目录');
    }
    const dir = handle;
    const canRead = await ensurePermission('read', false);
    if (!canRead) {
      status = 'denied';
      error = '需要授权才能读取应用根目录';
      emit();
      throw new WorkspaceError('DENIED', error);
    }

    let parsed: AppSettings | null;
    try {
      parsed = await readSettingsFromDir(dir);
    } catch (err) {
      if (err instanceof InvalidSettingsError) {
        status = 'error';
        invalidSettingsFile = true;
        error = err.message;
        emit();
        throw err;
      }
      if (getErrorName(err) === 'NotAllowedError' || getErrorName(err) === 'SecurityError') {
        status = 'denied';
        error = '未授权访问应用根目录';
        emit();
        throw new WorkspaceError('DENIED', error);
      }
      status = 'error';
      error = `读取 settings.json 失败：${getErrorMessage(err)}`;
      emit();
      throw new WorkspaceError('IO_ERROR', error);
    }

    let resolved: AppSettings;
    if (parsed === null) {
      // 文件不存在：以当前内存配置（启动时通常为默认值）写入初始 settings.json
      resolved = normalizeAppSettings(settings);
      if (readOpts.create) {
        const writable = await ensurePermission('readwrite', true);
        if (!writable) {
          status = 'denied';
          error = DENIED_SAVE_MESSAGE;
          emit();
          throw new WorkspaceError('DENIED', error);
        }
        await ensureFontsDir(dir);
        const json = await writeSettingsToDir(dir, resolved);
        await saveWorkspaceSettingsSnapshot(json);
      }
    } else {
      resolved = parsed;
      await saveWorkspaceSettingsSnapshot(serializeAppSettings(resolved));
    }

    status = 'ready';
    error = '';
    invalidSettingsFile = false;
    fromCache = false;
    applySettings(resolved, 'root');
    return resolved;
  }

  async function bindRoot(): Promise<AppSettings> {
    const picker = opts.showDirectoryPicker ?? getGlobalPicker();
    if (!picker) {
      const msg = '当前浏览器不支持目录授权，请使用 Chrome 或 Edge';
      status = 'error';
      invalidSettingsFile = false;
      error = msg;
      emit();
      toast.show(msg, { kind: 'error' });
      throw new WorkspaceError('UNSUPPORTED', msg);
    }

    let selected: FileSystemDirectoryHandle;
    try {
      selected = await picker({ id: PICKER_ID_WORKSPACE, mode: 'readwrite' });
    } catch (err) {
      if (getErrorName(err) === 'AbortError') throw err;
      const msg = `无法打开目录选择器：${getErrorMessage(err)}`;
      status = 'error';
      invalidSettingsFile = false;
      error = msg;
      emit();
      throw new WorkspaceError('IO_ERROR', msg);
    }

    try {
      await validateRoot(selected);
    } catch (err) {
      if (err instanceof WorkspaceError) {
        toast.show(err.message, { kind: 'warn' });
      }
      throw err;
    }

    handle = selected;
    invalidSettingsFile = false;
    await saveWorkspaceHandle(selected);
    await ensureFontsDir(selected);

    try {
      const loaded = await readFromRoot({ create: true });
      toast.show('已绑定应用根目录，配置已加载');
      return loaded;
    } catch (err) {
      if (err instanceof InvalidSettingsError) {
        // 回退缓存 / 默认配置，绝不覆盖坏文件
        toast.show(err.message, { kind: 'error' });
        applySettings(settings, 'cache');
      } else if (err instanceof WorkspaceError && err.code === 'DENIED') {
        toast.show(err.message, { kind: 'warn' });
      } else {
        const msg = getErrorMessage(err);
        status = 'error';
        error = msg;
        emit();
        toast.show(msg, { kind: 'error' });
      }
      throw err;
    }
  }

  async function authorize(): Promise<AppSettings> {
    if (!handle) {
      return bindRoot();
    }
    const ok = await ensurePermission('readwrite', true);
    if (!ok) {
      status = 'denied';
      error = '未授权访问应用根目录';
      emit();
      toast.show(DENIED_SAVE_MESSAGE, { kind: 'warn' });
      throw new WorkspaceError('DENIED', error);
    }
    try {
      return await readFromRoot({ create: true });
    } catch (err) {
      if (err instanceof InvalidSettingsError) {
        toast.show(err.message, { kind: 'error' });
        applySettings(settings, 'cache');
      } else if (err instanceof WorkspaceError && err.code === 'DENIED') {
        toast.show(err.message, { kind: 'warn' });
      }
      throw err;
    }
  }

  async function ensureWritable(
    writeOpts: { allowRequest?: boolean; silent?: boolean } = {}
  ): Promise<boolean> {
    const allowRequest = writeOpts.allowRequest ?? true;
    const silent = writeOpts.silent ?? false;

    if (invalidSettingsFile && status === 'error') {
      if (!silent) toast.show(CORRUPT_SAVE_MESSAGE, { kind: 'error' });
      return false;
    }

    if (!handle) {
      if (!silent) toast.show(DENIED_SAVE_MESSAGE, { kind: 'warn' });
      return false;
    }

    const ok = await ensurePermission('readwrite', allowRequest);
    if (!ok) {
      status = 'denied';
      error = DENIED_SAVE_MESSAGE;
      emit();
      if (!silent) toast.show(DENIED_SAVE_MESSAGE, { kind: 'warn' });
      return false;
    }

    return true;
  }

  async function performSaveSettings(mutatorOrNext: AppSettings | SettingsMutator): Promise<boolean> {
    // 绝不在 settings.json 损坏状态下强行覆盖用户的坏文件
    if (invalidSettingsFile && status === 'error') {
      toast.show(CORRUPT_SAVE_MESSAGE, { kind: 'error' });
      return false;
    }

    // 必须存在已绑定根目录
    if (!handle) {
      toast.show(DENIED_SAVE_MESSAGE, { kind: 'warn' });
      return false;
    }

    // 必须具备 readwrite 权限（pending 时主动发起授权请求）
    const ok = await ensurePermission('readwrite', true);
    if (!ok) {
      status = 'denied';
      error = DENIED_SAVE_MESSAGE;
      emit();
      toast.show(DENIED_SAVE_MESSAGE, { kind: 'warn' });
      return false;
    }

    let next: AppSettings;
    if (typeof mutatorOrNext === 'function') {
      const draft = cloneSettings(settings);
      let result: boolean | void;
      try {
        result = await mutatorOrNext(draft);
      } catch (err) {
        toast.show(`保存设置失败：${getErrorMessage(err)}`, { kind: 'error' });
        return false;
      }
      if (result === false) return false;
      next = normalizeAppSettings(draft);
    } else {
      next = normalizeAppSettings(mutatorOrNext);
    }

    try {
      await ensureFontsDir(handle);
      const json = await writeSettingsToDir(handle, next);
      await saveWorkspaceSettingsSnapshot(json);
      status = 'ready';
      error = '';
      invalidSettingsFile = false;
      fromCache = false;
      applySettings(next, 'write');
      return true;
    } catch (err) {
      const name = getErrorName(err);
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        status = 'denied';
        error = DENIED_SAVE_MESSAGE;
        emit();
        toast.show(DENIED_SAVE_MESSAGE, { kind: 'warn' });
      } else if (name === 'NotFoundError') {
        status = 'error';
        error = '应用目录已不可访问，请重新绑定';
        emit();
        toast.show(error, { kind: 'error' });
      } else {
        const msg = `写入 settings.json 失败：${getErrorMessage(err)}`;
        status = 'error';
        error = msg;
        emit();
        toast.show(msg, { kind: 'error' });
      }
      return false;
    }
  }

  function saveSettings(mutatorOrNext: AppSettings | SettingsMutator): Promise<boolean> {
    const task = saveQueue.then(
      () => performSaveSettings(mutatorOrNext),
      () => performSaveSettings(mutatorOrNext)
    );
    saveQueue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }

  function handleBannerAction(): void {
    const task =
      status === 'pending' || status === 'denied' || (status === 'error' && handle)
        ? authorize()
        : bindRoot();
    task.catch((err) => {
      if (getErrorName(err) === 'AbortError') return;
      // 其他错误已在 bindRoot / authorize 内提示
    });
  }

  function handleBannerDismiss(): void {
    dismissed = true;
    syncBanner();
  }

  bannerActionBtn?.addEventListener('click', handleBannerAction);
  bannerDismissBtn?.addEventListener('click', handleBannerDismiss);

  function init(): Promise<AppSettings> {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        const snap = await loadWorkspaceSnapshot();
        let initial = defaultAppSettings();
        if (snap.settingsJson) {
          try {
            initial = parseAppSettingsJson(snap.settingsJson);
            fromCache = true;
          } catch {
            initial = defaultAppSettings();
            fromCache = false;
          }
        }
        settings = initial;

        if (snap.handle) {
          handle = snap.handle;
          status = 'pending';
          emit();
          const perm = await queryPermission(handle, 'read');
          if (perm === 'granted') {
            try {
              return await readFromRoot({ create: false });
            } catch (err) {
              if (err instanceof InvalidSettingsError) {
                status = 'error';
                invalidSettingsFile = true;
                error = err.message;
                toast.show(err.message, { kind: 'error' });
              } else {
                status = 'denied';
                error = getErrorMessage(err);
              }
              applySettings(initial, 'cache');
              return initial;
            }
          }
          applySettings(initial, 'cache');
          return initial;
        }

        status = 'unbound';
        error = '';
        applySettings(initial, 'cache');
        return initial;
      } catch (err) {
        status = 'error';
        error = getErrorMessage(err);
        emit();
        return settings;
      }
    })();
    return initPromise;
  }

  return {
    init,
    bindRoot,
    authorize,
    readFromRoot,
    saveSettings,
    ensureWritable,
    ensureFontsDir: (dir) => ensureFontsDir(dir ?? handle),
    validateRoot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    syncBanner,
    getSettings: () => settings,
    getHandle: () => handle,
    getState,
    get status() {
      return status;
    },
    get error() {
      return error;
    },
    get fromCache() {
      return fromCache;
    },
    get rootName() {
      return handle?.name ?? '';
    },
    get invalidSettingsFile() {
      return invalidSettingsFile;
    },
    get settings() {
      return settings;
    },
    get handle() {
      return handle;
    },
  };
}
