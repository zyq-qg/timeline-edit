import {
  DEFAULT_FONT_STACK,
  DEFAULT_TYPOGRAPHY,
  FONT_CSS_FORMAT_MAP,
  FONT_MIME_MAP,
  MAX_FONTS,
  MAX_FONT_BYTES,
  TYPOGRAPHY_ROLES,
  computePrintTypographyPt,
  defaultTypography,
  isAllowedFontFormat,
  type AppSettings,
  type FontEntry,
  type FontFormat,
  type TypographyRole,
  type TypographyRoleConfig,
} from '../../../core/index.ts';
import {
  deleteCachedFont,
  getCachedFont,
  putCachedFont,
} from '../../../platform/workspace-db.ts';
import type { ToastApi } from '../../types.ts';
import type { WorkspaceManager } from './workspace.ts';

export type FontLoadState =
  | { state: 'loaded'; format: string; from: 'cache' | 'root' | 'upload' }
  | { state: 'missing'; error: string }
  | { state: 'loading' };

export interface FontUploadIssue {
  name: string;
  reason: string;
}

export interface FontUploadBatchResult {
  added: FontEntry[];
  skipped: FontUploadIssue[];
  errors: FontUploadIssue[];
}

export interface FontsRuntimeOptions {
  workspace: WorkspaceManager;
  toast: ToastApi;
  /** 排版变量应用完成后回调（用于通知画布重测卡片与连接线） */
  onTypographyApplied?: () => void;
  /** 字体状态或排版变化监听 */
  onChange?: () => void;
}

export interface FontsRuntime {
  init(): void;
  refresh(settings?: AppSettings): Promise<void>;
  ready(): Promise<void>;
  applyTypographyCssVars(settings?: AppSettings): void;
  getFontFamilyForRole(role: TypographyRole): string;
  cssForFamilies(families: readonly string[]): string;
  uploadFontFile(file: File): Promise<FontEntry>;
  uploadFiles(files: Iterable<File> | ArrayLike<File>): Promise<FontUploadBatchResult>;
  renameFont(id: string, name: string): Promise<boolean>;
  deleteFont(id: string): Promise<boolean>;
  setRole(role: TypographyRole, patch: Partial<TypographyRoleConfig>): Promise<boolean>;
  resetRole(role: TypographyRole): Promise<boolean>;
  resetTypography(): Promise<boolean>;
  getStatus(id: string): FontLoadState;
  subscribe(listener: () => void): () => void;
  readonly loadedIds: string[];
  readonly missingIds: string[];
}

interface LoadedFontRecord {
  face: FontFace;
  bytes: Uint8Array;
  hash: string;
  format: string;
  from: 'cache' | 'root' | 'upload';
}

interface RemovableDirHandle extends FileSystemDirectoryHandle {
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
}

/** 计算字体 ID 对应的唯一 CSS font-family 名称 */
export function fontFamilyOf(id: string): string {
  return `TLFont_${String(id).replace(/[^a-zA-Z0-9_]/g, '_')}`;
}

export function fontFormatOfName(name: string): string {
  const m = /\.([a-zA-Z0-9]+)$/.exec(String(name || ''));
  return m?.[1] ? m[1].toLowerCase() : '';
}

function baseName(name: string): string {
  return String(name || '').replace(/\.[^.]+$/, '');
}

/** 清理文件名中的非法字符并限制长度 */
export function sanitizeFontFileName(name: string): string {
  let s = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  if (!s) s = 'font';
  const ext = fontFormatOfName(s);
  const stem = baseName(s).slice(0, 80) || 'font';
  return stem + (ext ? `.${ext}` : '');
}

function uniqueFileName(desired: string, existingFiles: readonly string[]): string {
  const ext = fontFormatOfName(desired);
  const stem = ext ? desired.slice(0, -(ext.length + 1)) : desired;
  const used = new Set(existingFiles.map((f) => f.toLowerCase()));
  let candidate = desired;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${stem}-${n}${ext ? `.${ext}` : ''}`;
    n += 1;
  }
  return candidate;
}

export function formatFontBytes(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function toHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] ?? 0;
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}

/** 计算 SHA-256 十六进制哈希；无 crypto.subtle 时降级为双 FNV-1a 哈希 */
export async function hashFontBytes(bytes: Uint8Array): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
      const buf = new Uint8Array(bytes).buffer;
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return toHex(digest);
    }
  } catch {
    /* 降级到双 FNV 哈希 */
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i] ?? 0;
    h1 ^= byte;
    h1 = Math.imul(h1, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ byte, 2246822519) >>> 0;
  }
  return `fnv-${h1.toString(16)}-${h2.toString(16)}-${bytes.length}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function getErrorName(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err) {
    return String((err as { name?: unknown }).name ?? '');
  }
  return '';
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err ?? '字体操作失败');
}

function makeId(): string {
  return `ft_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 创建全局字体库与四角色排版运行时 */
export function createFontsRuntime(opts: FontsRuntimeOptions): FontsRuntime {
  const { workspace, toast, onTypographyApplied, onChange } = opts;

  const loaded = new Map<string, LoadedFontRecord>();
  const missing = new Map<string, string>();
  const listeners = new Set<() => void>();

  let currentSettings: AppSettings = workspace.getSettings();
  let lastKey = '';
  let refreshSeq = 0;
  let refreshPromise: Promise<void> = Promise.resolve();
  let warnedSig = '';
  let inited = false;

  function emitChange(): void {
    if (onChange) {
      try {
        onChange();
      } catch (err) {
        console.warn('[fonts] onChange error:', err);
      }
    }
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch (err) {
        console.warn('[fonts] listener error:', err);
      }
    }
  }

  function unload(id: string): void {
    const cur = loaded.get(id);
    if (!cur) return;
    try {
      document.fonts.delete(cur.face);
    } catch {
      /* 忽略 */
    }
    loaded.delete(id);
  }

  async function loadFontFace(id: string, bytes: Uint8Array): Promise<FontFace> {
    const family = fontFamilyOf(id);
    const bufferCopy = new Uint8Array(bytes).buffer;
    let face: FontFace;
    try {
      face = new FontFace(family, bufferCopy);
    } catch {
      throw new Error('浏览器无法解析这个字体文件');
    }
    try {
      const readyFace = await face.load();
      document.fonts.add(readyFace);
      return readyFace;
    } catch {
      throw new Error('不是有效的字体文件，或浏览器不支持这个字体格式');
    }
  }

  function getFontFamilyForRole(role: TypographyRole): string {
    const roles = currentSettings.typography?.roles ?? defaultTypography();
    const cfg = roles[role];
    if (cfg && cfg.fontId && loaded.has(cfg.fontId)) {
      return `"${fontFamilyOf(cfg.fontId)}", ${DEFAULT_FONT_STACK}`;
    }
    return DEFAULT_FONT_STACK;
  }

  function applyTypographyCssVars(settings?: AppSettings): void {
    currentSettings = settings ?? currentSettings ?? workspace.getSettings();
    const roles = currentSettings.typography?.roles ?? defaultTypography();
    const rootStyle = document.documentElement.style;

    for (const role of TYPOGRAPHY_ROLES) {
      const cfg = roles[role] ?? DEFAULT_TYPOGRAPHY[role];
      const family = getFontFamilyForRole(role);
      const size = `${cfg.size}px`;
      const weight = String(cfg.weight);
      const line = String(cfg.lineHeight);

      // 简写变量（--ui-* / --title-* / --body-* / --time-*）
      rootStyle.setProperty(`--${role}-font`, family);
      rootStyle.setProperty(`--${role}-size`, size);
      rootStyle.setProperty(`--${role}-weight`, weight);
      rootStyle.setProperty(`--${role}-line`, line);

      // 兼容别名（--typo-*）
      rootStyle.setProperty(`--typo-${role}-font`, family);
      rootStyle.setProperty(`--typo-${role}-size`, size);
      rootStyle.setProperty(`--typo-${role}-weight`, weight);
      rootStyle.setProperty(`--typo-${role}-line`, line);
    }

    const pt = computePrintTypographyPt(roles);
    rootStyle.setProperty('--print-title-size', pt.title);
    rootStyle.setProperty('--print-title-weight', String(pt.titleWeight));
    rootStyle.setProperty('--print-title-line', String(pt.titleLineHeight));
    rootStyle.setProperty('--print-body-size', pt.body);
    rootStyle.setProperty('--print-body-weight', String(pt.bodyWeight));
    rootStyle.setProperty('--print-body-line', String(pt.bodyLineHeight));
    rootStyle.setProperty('--print-time-size', pt.time);
    rootStyle.setProperty('--print-time-weight', String(pt.timeWeight));
    rootStyle.setProperty('--print-time-line', String(pt.timeLineHeight));

    onTypographyApplied?.();
  }

  function cssForFamilies(families: readonly string[]): string {
    const joined = families.join(' ');
    let out = '';
    for (const [id, entry] of loaded.entries()) {
      const family = fontFamilyOf(id);
      if (!joined.includes(family)) continue;
      const fmt: FontFormat | null = isAllowedFontFormat(entry.format) ? entry.format : null;
      const cssFmt = fmt ? FONT_CSS_FORMAT_MAP[fmt] : 'truetype';
      const mime = fmt ? FONT_MIME_MAP[fmt] : 'application/octet-stream';
      const b64 = bytesToBase64(entry.bytes);
      out += `@font-face{font-family:"${family}";src:url(data:${mime};base64,${b64}) format("${cssFmt}");font-weight:100 900;font-style:normal;}`;
    }
    return out;
  }

  async function restoreFromCacheOne(font: FontEntry): Promise<boolean> {
    const existing = loaded.get(font.id);
    if (existing && existing.hash === font.hash && existing.face.status === 'loaded') {
      return true;
    }
    const cached = await getCachedFont(font.id);
    if (!cached || !cached.bytes.length) return false;
    if (font.hash && cached.hash !== font.hash) return false;
    try {
      if (existing) unload(font.id);
      const face = await loadFontFace(font.id, cached.bytes);
      loaded.set(font.id, {
        face,
        bytes: cached.bytes,
        hash: font.hash || cached.hash,
        format: font.format,
        from: 'cache',
      });
      missing.delete(font.id);
      return true;
    } catch {
      unload(font.id);
      return false;
    }
  }

  async function verifyFromRootOne(font: FontEntry): Promise<void> {
    const dir = workspace.getHandle();
    if (!dir || workspace.status !== 'ready') return;

    try {
      const fontsDir = await dir.getDirectoryHandle('fonts', { create: false });
      const fh = await fontsDir.getFileHandle(font.file);
      const file = await fh.getFile();
      const bytes = new Uint8Array(await file.arrayBuffer());
      const actualHash = await hashFontBytes(bytes);

      if (font.hash && actualHash !== font.hash) {
        throw new Error(`字体「${font.name}」文件与清单 SHA-256 哈希不符`);
      }

      const existing = loaded.get(font.id);
      if (!existing || existing.hash !== actualHash || existing.face.status !== 'loaded') {
        if (existing) unload(font.id);
        const face = await loadFontFace(font.id, bytes);
        loaded.set(font.id, {
          face,
          bytes,
          hash: font.hash || actualHash,
          format: font.format,
          from: 'root',
        });
      } else if (existing.from === 'cache') {
        loaded.set(font.id, { ...existing, bytes, from: 'root' });
      }

      missing.delete(font.id);
      await putCachedFont({
        id: font.id,
        bytes,
        hash: font.hash || actualHash,
        format: font.format,
        name: font.name,
      });
    } catch (err) {
      unload(font.id);
      missing.set(font.id, getErrorMessage(err) || `字体「${font.name}」无法加载`);
    }
  }

  function manifestKey(settings: AppSettings): string {
    return `${JSON.stringify(settings.fonts)}|${workspace.status}|${workspace.getHandle() ? 'h' : 'n'}`;
  }

  function refresh(nextSettings?: AppSettings): Promise<void> {
    currentSettings = nextSettings ?? currentSettings ?? workspace.getSettings();
    const key = manifestKey(currentSettings);
    if (key === lastKey) return refreshPromise;
    lastKey = key;

    const seq = ++refreshSeq;
    const manifest = currentSettings.fonts;
    const validIds = new Set(manifest.map((f) => f.id));

    for (const id of Array.from(loaded.keys())) {
      if (!validIds.has(id)) {
        unload(id);
        missing.delete(id);
      }
    }
    for (const id of Array.from(missing.keys())) {
      if (!validIds.has(id)) {
        missing.delete(id);
      }
    }

    const isRootReady = workspace.status === 'ready' && workspace.getHandle() !== null;

    refreshPromise = (async () => {
      // 第一阶段：从 font-cache 快速恢复，保证授权前界面与画布立即显示自定义字体
      await Promise.all(manifest.map((font) => restoreFromCacheOne(font)));
      if (seq !== refreshSeq) return;
      applyTypographyCssVars(currentSettings);

      // 第二阶段：工作空间 ready 后从根目录 fonts/ 读取并核对 SHA-256 哈希
      if (isRootReady) {
        await Promise.all(manifest.map((font) => verifyFromRootOne(font)));
      } else {
        for (const font of manifest) {
          if (!loaded.has(font.id)) {
            missing.set(font.id, '字体文件未缓存，等待授权应用根目录后加载');
          }
        }
      }

      if (seq !== refreshSeq) return;
      applyTypographyCssVars(currentSettings);

      const missCount = manifest.filter((f) => missing.has(f.id)).length;
      if (missCount > 0 && isRootReady && warnedSig !== key) {
        warnedSig = key;
        toast.show(
          `有 ${missCount} 个字体缺失、损坏或校验不符，已回退默认字体；可到「设置 → 字体」查看`,
          { kind: 'warn' }
        );
      }
      emitChange();
    })();

    return refreshPromise;
  }

  async function uploadFontFile(file: File): Promise<FontEntry> {
    const originalName = file?.name || '字体';
    const ext = fontFormatOfName(originalName);
    if (!isAllowedFontFormat(ext)) {
      throw new Error('不支持的字体格式（仅支持 woff2 / woff / ttf / otf）');
    }
    if (!file.size) {
      throw new Error('文件为空');
    }
    if (file.size > MAX_FONT_BYTES) {
      throw new Error(`文件超过 ${formatFontBytes(MAX_FONT_BYTES)} 上限`);
    }
    const existingFonts = workspace.getSettings().fonts;
    if (existingFonts.length >= MAX_FONTS) {
      throw new Error(`字体库最多保存 ${MAX_FONTS} 个字体`);
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const hash = await hashFontBytes(bytes);

    const dup = workspace.getSettings().fonts.find((f) => f.hash === hash);
    if (dup) {
      throw new Error(`与已有字体「${dup.name}」内容相同`);
    }

    // 先用 FontFace.load() 校验能否真实解析，损坏字体不写盘不入库
    const id = makeId();
    const face = await loadFontFace(id, bytes);

    // 写入前确保工作空间有 readwrite 权限
    const writableOk = await workspace.ensureWritable({ allowRequest: true });
    if (!writableOk) {
      try {
        document.fonts.delete(face);
      } catch {
        /* 忽略 */
      }
      throw new Error('未授权访问应用根目录，修改未保存');
    }

    const fontsDir = await workspace.ensureFontsDir();
    if (!fontsDir) {
      try {
        document.fonts.delete(face);
      } catch {
        /* 忽略 */
      }
      throw new Error('无法访问应用根目录的 fonts/ 文件夹');
    }

    const existingFiles = workspace.getSettings().fonts.map((f) => f.file);
    const fileName = uniqueFileName(sanitizeFontFileName(originalName), existingFiles);
    const entry: FontEntry = {
      id,
      file: fileName,
      name: baseName(originalName).trim().slice(0, 60) || '字体',
      format: ext,
      size: bytes.length,
      hash,
      createdAt: new Date().toISOString(),
    };

    try {
      const fh = await fontsDir.getFileHandle(fileName, { create: true });
      const writable = await fh.createWritable();
      await writable.write(new Uint8Array(bytes));
      await writable.close();
    } catch (err) {
      try {
        document.fonts.delete(face);
      } catch {
        /* 忽略 */
      }
      throw new Error(`写入 fonts/${fileName} 失败：${getErrorMessage(err)}`);
    }

    const saved = await workspace.saveSettings((draft) => {
      draft.fonts.push(entry);
    });
    if (!saved) {
      // settings.json 没写成功：撤回刚写入的字体文件与 FontFace
      try {
        await (fontsDir as RemovableDirHandle).removeEntry(fileName);
      } catch {
        /* 忽略 */
      }
      try {
        document.fonts.delete(face);
      } catch {
        /* 忽略 */
      }
      throw new Error('未能保存字体清单到 settings.json');
    }

    loaded.set(id, { face, bytes, hash, format: ext, from: 'upload' });
    missing.delete(id);
    await putCachedFont({
      id,
      bytes,
      hash,
      format: ext,
      name: entry.name,
    });
    currentSettings = workspace.getSettings();
    applyTypographyCssVars(currentSettings);
    emitChange();
    return entry;
  }

  async function uploadFiles(
    files: Iterable<File> | ArrayLike<File>
  ): Promise<FontUploadBatchResult> {
    const results: FontUploadBatchResult = { added: [], skipped: [], errors: [] };
    const list = Array.from(files);
    if (list.length === 0) return results;

    for (const file of list) {
      const name = file?.name || '字体';
      const ext = fontFormatOfName(name);
      if (!isAllowedFontFormat(ext)) {
        results.skipped.push({
          name,
          reason: '不支持的字体格式（仅支持 woff2 / woff / ttf / otf）',
        });
        continue;
      }
      if (!file.size) {
        results.errors.push({ name, reason: '文件为空' });
        continue;
      }
      if (file.size > MAX_FONT_BYTES) {
        results.skipped.push({ name, reason: `文件超过 ${formatFontBytes(MAX_FONT_BYTES)} 上限` });
        continue;
      }
      if (workspace.getSettings().fonts.length >= MAX_FONTS) {
        results.skipped.push({ name, reason: `字体库最多保存 ${MAX_FONTS} 个字体` });
        continue;
      }
      try {
        const entry = await uploadFontFile(file);
        results.added.push(entry);
      } catch (err) {
        const msg = getErrorMessage(err);
        if (msg.includes('内容相同') || msg.includes('上限') || msg.includes('最多保存')) {
          results.skipped.push({ name, reason: msg });
        } else {
          results.errors.push({ name, reason: msg });
        }
      }
    }

    currentSettings = workspace.getSettings();
    applyTypographyCssVars(currentSettings);
    emitChange();
    return results;
  }

  async function renameFont(id: string, name: string): Promise<boolean> {
    let trimmed = String(name || '').trim();
    if (!trimmed) {
      throw new Error('字体名称不能为空');
    }
    if (trimmed.length > 60) {
      trimmed = trimmed.slice(0, 60);
    }
    const ok = await workspace.saveSettings((draft) => {
      const entry = draft.fonts.find((f) => f.id === id);
      if (!entry) return false;
      entry.name = trimmed;
      return true;
    });
    if (!ok) return false;
    currentSettings = workspace.getSettings();
    applyTypographyCssVars(currentSettings);
    emitChange();
    return true;
  }

  async function deleteFont(id: string): Promise<boolean> {
    const entry = workspace.getSettings().fonts.find((f) => f.id === id);
    if (!entry) return false;

    const writableOk = await workspace.ensureWritable({ allowRequest: true });
    if (!writableOk) return false;

    const saved = await workspace.saveSettings((draft) => {
      draft.fonts = draft.fonts.filter((f) => f.id !== id);
      // 仅把引用该字体的角色 fontId 回退为空，保留 size / weight / lineHeight
      for (const role of TYPOGRAPHY_ROLES) {
        const cfg = draft.typography.roles[role];
        if (cfg && cfg.fontId === id) {
          cfg.fontId = '';
        }
      }
    });
    if (!saved) return false;

    // 尝试删除 fonts/ 中的物理文件（已不存在时容错继续）
    const fontsDir = await workspace.ensureFontsDir();
    if (fontsDir) {
      try {
        await (fontsDir as RemovableDirHandle).removeEntry(entry.file);
      } catch (err) {
        if (getErrorName(err) !== 'NotFoundError') {
          console.warn('[fonts] removeEntry failed:', err);
        }
      }
    }

    unload(id);
    missing.delete(id);
    await deleteCachedFont(id);
    currentSettings = workspace.getSettings();
    applyTypographyCssVars(currentSettings);
    emitChange();
    return true;
  }

  async function setRole(
    role: TypographyRole,
    patch: Partial<TypographyRoleConfig>
  ): Promise<boolean> {
    const ok = await workspace.saveSettings((draft) => {
      const cfg = draft.typography.roles[role];
      if (!cfg) return false;
      if (patch.fontId !== undefined) cfg.fontId = String(patch.fontId || '');
      if (patch.size !== undefined) cfg.size = Number(patch.size);
      if (patch.weight !== undefined) cfg.weight = Number(patch.weight);
      if (patch.lineHeight !== undefined) cfg.lineHeight = Number(patch.lineHeight);
      return true;
    });
    if (!ok) return false;
    currentSettings = workspace.getSettings();
    applyTypographyCssVars(currentSettings);
    emitChange();
    return true;
  }

  async function resetRole(role: TypographyRole): Promise<boolean> {
    const def = DEFAULT_TYPOGRAPHY[role];
    return setRole(role, {
      fontId: def.fontId,
      size: def.size,
      weight: def.weight,
      lineHeight: def.lineHeight,
    });
  }

  async function resetTypography(): Promise<boolean> {
    const ok = await workspace.saveSettings((draft) => {
      draft.typography = { roles: defaultTypography() };
    });
    if (!ok) return false;
    currentSettings = workspace.getSettings();
    applyTypographyCssVars(currentSettings);
    emitChange();
    return true;
  }

  function getStatus(id: string): FontLoadState {
    const rec = loaded.get(id);
    if (rec) return { state: 'loaded', format: rec.format, from: rec.from };
    const err = missing.get(id);
    if (err) return { state: 'missing', error: err };
    return { state: 'loading' };
  }

  function init(): void {
    if (inited) return;
    inited = true;
    currentSettings = workspace.getSettings();
    applyTypographyCssVars(currentSettings);
    void refresh(currentSettings);
  }

  return {
    init,
    refresh,
    ready: () => refreshPromise,
    applyTypographyCssVars,
    getFontFamilyForRole,
    cssForFamilies,
    uploadFontFile,
    uploadFiles,
    renameFont,
    deleteFont,
    setRole,
    resetRole,
    resetTypography,
    getStatus,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get loadedIds() {
      return Array.from(loaded.keys());
    },
    get missingIds() {
      return Array.from(missing.keys());
    },
  };
}
