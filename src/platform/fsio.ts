import {
  PICKER_ID_PROJECT,
  ext,
  guessMime,
  hasOwn,
  normalizeProject,
  openZipArchive,
  readZip,
  safeFileName,
  writeZip,
  writeZipBlob,
  writeZipToStream,
  type LazyZipEntry,
  type Project,
  type TimelineStore,
  type ZipInputEntry,
  type ZipOutputEntry,
} from '../core/index.ts';
import type { AssetRuntimeProvider } from '../ui/types.ts';

export interface PickerFileType {
  description: string;
  accept: Record<string, string[]>;
}

export interface FileWritableLike {
  write(data: Uint8Array | Blob | ArrayBuffer): Promise<void>;
  close(): Promise<void>;
}

export interface FileHandleLike {
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<FileWritableLike | WritableStream<Uint8Array>>;
}

interface PickerWindow {
  showOpenFilePicker?: (opts: {
    id?: string;
    types?: PickerFileType[];
    multiple?: boolean;
  }) => Promise<FileHandleLike[]>;
  showSaveFilePicker?: (opts: {
    id?: string;
    suggestedName?: string;
    types?: PickerFileType[];
  }) => Promise<FileHandleLike>;
}

export interface PackedProject {
  bytes: Uint8Array;
  skipped: number;
}

export interface LoadProjectResult {
  warnings: string[];
  restored: number;
  missing: number;
  name: string;
}

export interface ReadHandleResult {
  bytes: Uint8Array;
  entries: ZipOutputEntry[];
  raw: unknown;
  project: Project;
  warnings: string[];
  name: string;
}

export interface SaveProjectResult {
  mode: 'handle' | 'download';
  name: string;
  skipped: number;
}

export interface WriteHandleResult {
  mode: 'handle';
  name: string;
}

export interface RelinkResult {
  matched: number;
  stillMissing: number;
}

export interface LocalFileData {
  name: string;
  type: string;
  path: string;
  size: number;
  bytes: Uint8Array;
}

export interface ProjectFsio {
  open(): Promise<LoadProjectResult | null>;
  openFile(file: File): Promise<LoadProjectResult>;
  loadFromBytes(input: unknown, name?: string): Promise<LoadProjectResult>;
  readHandle(handle: FileHandleLike | null | undefined): Promise<ReadHandleResult>;
  save(): Promise<SaveProjectResult>;
  saveAs(prepacked?: PackedProject): Promise<SaveProjectResult>;
  pack(): Promise<PackedProject>;
  packProject(
    project: Project,
    extraBytes?: Readonly<Record<string, Uint8Array>> | null
  ): Promise<PackedProject>;
  writeHandle(
    handle: FileHandleLike | null | undefined,
    bytes: Uint8Array,
    baseJson?: string
  ): Promise<WriteHandleResult>;
  relink(files: readonly File[]): Promise<RelinkResult>;
  reset(): void;
  adoptFileName(name?: string): void;
  adoptHandle(handle: FileHandleLike | null | undefined, name?: string, baseJson?: string): void;
  setBase(json?: string): void;
  downloadBytes(bytes: Uint8Array, name: string, mime?: string): void;
  supportsHandles(): boolean;
  readonly fileName: string;
  readonly hasHandle: boolean;
  readonly handle: FileHandleLike | null;
  readonly baseJson: string;
}

export const PROJECT_PICKER_TYPES: PickerFileType[] = [
  {
    description: '时间轴项目（.zip）',
    accept: { 'application/zip': ['.zip'] },
  },
];

function toBlobPart(bytes: Uint8Array): BlobPart {
  if (bytes.buffer instanceof ArrayBuffer) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  return bytes.slice();
}

function isNativeWritableStream(
  writable: FileWritableLike | WritableStream<Uint8Array>
): writable is WritableStream<Uint8Array> {
  return (
    typeof WritableStream !== 'undefined' &&
    writable instanceof WritableStream &&
    typeof writable.getWriter === 'function'
  );
}

function findProjectJsonEntry<T extends { name: string }>(entries: readonly T[]): T | null {
  let main: T | null = null;
  for (const entry of entries) {
    if (entry.name === 'project.json' || /(^|\/)project\.json$/.test(entry.name)) {
      main = entry;
    }
  }
  return main;
}

function parseProjectJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8').decode(bytes));
  } catch {
    throw new Error('project.json 已损坏，无法解析');
  }
}

function triggerBlobDownload(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 2000);
}

async function writeRawBytesToWritable(
  writable: FileWritableLike | WritableStream<Uint8Array>,
  bytes: Uint8Array
): Promise<void> {
  if (typeof (writable as FileWritableLike).write === 'function') {
    const target = writable as FileWritableLike;
    await target.write(bytes);
    await target.close();
    return;
  }
  const writer = (writable as WritableStream<Uint8Array>).getWriter();
  try {
    await writer.write(bytes);
    await writer.close();
  } catch (err) {
    await writer.abort(err).catch(() => {});
    throw err;
  }
}

/**
 * 通过 FileReader 读取用户选中的本地文件。
 * 坏对象或伪造文件会返回 rejected Promise，供上层统一提示失败。
 */
export function readLocalFile(file: File): Promise<LocalFileData> {
  return new Promise<LocalFileData>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => {
      reject(new Error(`读取文件「${file?.name || '未知文件'}」失败`));
    };
    reader.onload = () => {
      if (!(reader.result instanceof ArrayBuffer)) {
        reject(new Error(`读取文件「${file?.name || '未知文件'}」失败`));
        return;
      }
      const pathVal = (file as File & { path?: unknown }).path;
      resolve({
        name: file.name,
        type: file.type || guessMime(file.name),
        path: typeof pathVal === 'string' ? pathVal : '',
        size: file.size,
        bytes: new Uint8Array(reader.result),
      });
    };
    reader.readAsArrayBuffer(file);
  });
}

/**
 * 创建项目文件读写控制器：
 * - 支持 File System Access API 句柄读写与跨会话目录记忆（共享 PICKER_ID_PROJECT）；
 * - 真实 WritableStream 流式写出 ZIP64，兼容测试 mock 的 { write, close } 对象；
 * - 浏览器不支持句柄时自动降级为 <input type="file"> 与 <a download>。
 */
export function createProjectFsio(opts: {
  store: TimelineStore;
  assets: AssetRuntimeProvider;
}): ProjectFsio {
  const { store, assets } = opts;

  let fileHandle: FileHandleLike | null = null;
  let fileName = '';
  let localBaseJson = '';

  function getPickerWindow(): PickerWindow {
    return (typeof window !== 'undefined' ? window : globalThis) as unknown as PickerWindow;
  }

  function supportsHandles(): boolean {
    const win = getPickerWindow();
    return (
      typeof win.showOpenFilePicker === 'function' &&
      typeof win.showSaveFilePicker === 'function'
    );
  }

  function suggestedName(): string {
    return `${safeFileName(store.project.meta.title)}.zip`;
  }

  function buildZipEntries(
    data: Project,
    jsonText: string,
    extraBytes?: Readonly<Record<string, Uint8Array>> | null
  ): { files: ZipInputEntry[]; skipped: number } {
    const files: ZipInputEntry[] = [{ name: 'project.json', bytes: jsonText }];
    let skipped = 0;

    const projectAssets = data.assets || {};
    for (const id of Object.keys(projectAssets)) {
      if (!hasOwn(projectAssets, id)) continue;
      const asset = projectAssets[id];
      if (!asset || asset.mode !== 'embed') continue;
      const extra = extraBytes && hasOwn(extraBytes, id) ? extraBytes[id] : undefined;
      const bytes = extra ?? assets.bytesOf(id);
      if (!bytes) {
        skipped++;
        continue;
      }
      // 兜底：条目名不能为空，否则素材会写进无名条目导致下次打开找不回来
      const entryName = asset.file || `assets/${id}.${ext(asset.name) || 'bin'}`;
      files.push({ name: entryName, bytes });
    }

    return { files, skipped };
  }

  async function pack(): Promise<PackedProject> {
    const text = store.serialize();
    const data = JSON.parse(text) as Project;
    const { files, skipped } = buildZipEntries(data, text);
    const bytes = await writeZip(files);
    return { bytes, skipped };
  }

  async function packProject(
    project: Project,
    extraBytes?: Readonly<Record<string, Uint8Array>> | null
  ): Promise<PackedProject> {
    const data = JSON.parse(JSON.stringify(project)) as Project;
    const text = JSON.stringify(data, null, 2);
    const { files, skipped } = buildZipEntries(data, text, extraBytes);
    const bytes = await writeZip(files);
    return { bytes, skipped };
  }

  async function loadFromBytes(input: unknown, name?: string): Promise<LoadProjectResult> {
    const archive = await openZipArchive(input);
    try {
      const main = findProjectJsonEntry(archive.entries);
      if (!main) {
        throw new Error('这个 zip 里没有 project.json，不是时间轴项目');
      }

      const rawBytes = await main.readBytes();
      const raw = parseProjectJson(rawBytes);

      // 先校验结构：通过前绝不触碰当前 store 与 assets
      const checked = normalizeProject(raw);

      // 先读取包内所有嵌入素材字节（若任意条目 CRC 损坏，仍不会清空当前会话）
      const entryByName = new Map<string, LazyZipEntry>();
      for (const entry of archive.entries) {
        entryByName.set(entry.name, entry);
      }

      const restoredEntries: Array<{ id: string; bytes: Uint8Array; mime: string }> = [];
      for (const id of Object.keys(checked.project.assets)) {
        if (!hasOwn(checked.project.assets, id)) continue;
        const asset = checked.project.assets[id];
        if (!asset || asset.mode !== 'embed' || !asset.file) continue;
        const entry = entryByName.get(asset.file);
        if (!entry) continue;
        const bytes = await entry.readBytes();
        restoredEntries.push({ id, bytes, mime: asset.mime });
      }

      // 记住当前会话已加载字节的素材，重新打开同一项目时可无缝复用同名 path 素材
      const previous = new Map<string, { name: string; bytes: Uint8Array }>();
      for (const id of Object.keys(store.project.assets)) {
        if (!hasOwn(store.project.assets, id)) continue;
        const prevAsset = store.project.assets[id];
        const prevBytes = assets.bytesOf(id);
        if (prevAsset && prevBytes) {
          previous.set(id, { name: prevAsset.name, bytes: prevBytes });
        }
      }

      assets.clear();

      // 所有嵌入素材与复用 path 素材必须在 store.load 之前就位，确保首次重绘立即可见
      for (const item of restoredEntries) {
        assets.adopt(item.id, item.bytes, item.mime);
      }
      for (const id of Object.keys(checked.project.assets)) {
        if (!hasOwn(checked.project.assets, id)) continue;
        const asset = checked.project.assets[id];
        if (!asset || asset.mode !== 'path' || assets.has(id)) continue;
        const old = previous.get(id);
        if (old && old.name === asset.name) {
          assets.adopt(id, old.bytes, asset.mime);
        }
      }

      const warnings = store.load(raw);

      const lost = assets.missingIds(store.project).filter((id) => {
        const asset = store.project.assets[id];
        return Boolean(asset && asset.mode === 'embed');
      });
      if (lost.length > 0) {
        warnings.push(`有 ${lost.length} 个嵌入素材在包里找不到，可能已损坏`);
      }

      fileHandle = null;
      fileName = name || 'project.zip';
      localBaseJson = '';

      return {
        warnings,
        restored: restoredEntries.length,
        missing: assets.missingIds(store.project).length,
        name: fileName,
      };
    } finally {
      await archive.close();
    }
  }

  async function readHandle(handle: FileHandleLike | null | undefined): Promise<ReadHandleResult> {
    if (!handle || typeof handle.getFile !== 'function') {
      throw new Error('没有可用的本地文件句柄');
    }
    const file = await handle.getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const entries = await readZip(bytes);
    const main = findProjectJsonEntry(entries);
    if (!main) {
      throw new Error('这个 zip 里没有 project.json，不是时间轴项目');
    }
    const raw = parseProjectJson(main.bytes);
    const checked = normalizeProject(raw);
    return {
      bytes,
      entries,
      raw,
      project: checked.project,
      warnings: checked.warnings,
      name: handle.name || 'project.zip',
    };
  }

  async function open(): Promise<LoadProjectResult | null> {
    if (supportsHandles()) {
      const showOpen = getPickerWindow().showOpenFilePicker!;
      const handles = await showOpen({
        id: PICKER_ID_PROJECT,
        types: PROJECT_PICKER_TYPES,
        multiple: false,
      });
      const handle = handles[0];
      if (!handle) return null;
      const file = await handle.getFile();
      const result = await loadFromBytes(file, file.name);
      fileHandle = handle;
      localBaseJson = JSON.stringify(store.project);
      result.name = file.name;
      return result;
    }

    return new Promise<LoadProjectResult | null>((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.zip,application/zip';
      input.style.display = 'none';
      document.body.appendChild(input);

      let settled = false;
      const cleanup = () => {
        if (input.parentNode) input.parentNode.removeChild(input);
      };

      input.addEventListener('cancel', () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(null);
      });

      input.addEventListener('change', () => {
        if (settled) return;
        settled = true;
        const file = input.files?.[0];
        cleanup();
        if (!file) {
          resolve(null);
          return;
        }
        loadFromBytes(file, file.name).then(resolve, reject);
      });

      input.click();
    });
  }

  async function openFile(file: File): Promise<LoadProjectResult> {
    const result = await loadFromBytes(file, file.name);
    result.name = file.name;
    return result;
  }

  function downloadBytes(bytes: Uint8Array, name: string, mime = 'application/zip'): void {
    const blob = new Blob([toBlobPart(bytes)], { type: mime });
    triggerBlobDownload(blob, name);
  }

  async function saveToTarget(
    handle: FileHandleLike | null,
    targetName: string,
    prepacked?: PackedProject
  ): Promise<SaveProjectResult> {
    if (handle) {
      let skipped = 0;
      const writable = await handle.createWritable();
      if (prepacked) {
        skipped = prepacked.skipped;
        await writeRawBytesToWritable(writable, prepacked.bytes);
      } else {
        const text = store.serialize();
        const data = JSON.parse(text) as Project;
        const built = buildZipEntries(data, text);
        skipped = built.skipped;
        if (isNativeWritableStream(writable)) {
          await writeZipToStream(writable, built.files);
        } else {
          const bytes = await writeZip(built.files);
          await writeRawBytesToWritable(writable, bytes);
        }
      }
      fileHandle = handle;
      fileName = targetName || fileName;
      localBaseJson = store.serialize();
      return { mode: 'handle', name: fileName, skipped };
    }

    let skipped = 0;
    const downloadName = targetName || fileName || suggestedName();
    if (prepacked) {
      skipped = prepacked.skipped;
      downloadBytes(prepacked.bytes, downloadName);
    } else {
      const text = store.serialize();
      const data = JSON.parse(text) as Project;
      const built = buildZipEntries(data, text);
      skipped = built.skipped;
      const blob = await writeZipBlob(built.files);
      triggerBlobDownload(blob, downloadName);
    }
    fileHandle = null;
    fileName = downloadName;
    localBaseJson = '';
    return { mode: 'download', name: downloadName, skipped };
  }

  async function writeHandle(
    handle: FileHandleLike | null | undefined,
    bytes: Uint8Array,
    baseJson?: string
  ): Promise<WriteHandleResult> {
    if (!handle) {
      throw new Error('没有可用的本地文件句柄');
    }
    const writable = await handle.createWritable();
    await writeRawBytesToWritable(writable, bytes);
    fileHandle = handle;
    fileName = handle.name || fileName;
    localBaseJson = baseJson || '';
    return { mode: 'handle', name: fileName };
  }

  async function save(): Promise<SaveProjectResult> {
    if (fileHandle) {
      return saveToTarget(fileHandle, fileName);
    }
    return saveAs();
  }

  async function saveAs(prepacked?: PackedProject): Promise<SaveProjectResult> {
    if (supportsHandles()) {
      const showSave = getPickerWindow().showSaveFilePicker!;
      const handle = await showSave({
        id: PICKER_ID_PROJECT,
        suggestedName: suggestedName(),
        types: PROJECT_PICKER_TYPES,
      });
      return saveToTarget(handle, handle.name, prepacked);
    }
    return saveToTarget(null, suggestedName(), prepacked);
  }

  async function relink(files: readonly File[]): Promise<RelinkResult> {
    const project = store.project;
    const pending = assets.missingIds(project);
    if (pending.length === 0) {
      return { matched: 0, stillMissing: 0 };
    }

    const loaded = await Promise.all(
      files.map((file) => readLocalFile(file).catch(() => null))
    );

    let matched = 0;
    for (const item of loaded) {
      if (!item) continue;
      const id = pending.find((pid) => {
        if (!hasOwn(project.assets, pid) || assets.has(pid)) return false;
        const asset = project.assets[pid];
        if (!asset) return false;
        if (item.path && asset.path && item.path === asset.path) return true;
        return item.name === asset.name;
      });
      if (!id) continue;
      const targetAsset = project.assets[id];
      if (!targetAsset) continue;
      assets.adopt(id, item.bytes, targetAsset.mime);
      matched++;
    }

    return { matched, stillMissing: assets.missingIds(project).length };
  }

  function reset(): void {
    fileHandle = null;
    fileName = '';
    localBaseJson = '';
    assets.clear();
  }

  function adoptFileName(name?: string): void {
    fileHandle = null;
    fileName = name || '';
    localBaseJson = '';
  }

  function adoptHandle(
    handle: FileHandleLike | null | undefined,
    name?: string,
    baseJson?: string
  ): void {
    fileHandle = handle || null;
    fileName = name || (handle ? handle.name : '') || '';
    localBaseJson = baseJson || '';
  }

  function setBase(json?: string): void {
    localBaseJson = json || '';
  }

  return {
    open,
    openFile,
    loadFromBytes,
    readHandle,
    save,
    saveAs,
    pack,
    packProject,
    writeHandle,
    relink,
    reset,
    adoptFileName,
    adoptHandle,
    setBase,
    downloadBytes,
    supportsHandles,
    get fileName(): string {
      return fileName;
    },
    get hasHandle(): boolean {
      return Boolean(fileHandle);
    },
    get handle(): FileHandleLike | null {
      return fileHandle;
    },
    get baseJson(): string {
      return localBaseJson;
    },
  };
}
