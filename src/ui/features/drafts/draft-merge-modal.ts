import {
  PICKER_ID_PROJECT,
  WRITEBACK_TOAST_MS,
  eqProject,
  hasOwn,
  lineDiff,
  mergeProjects,
  normalizeProject,
  setOwn,
  type MergeChoices,
  type MergeResult,
  type MergeSide,
  type Project,
} from '../../../core/index.ts';
import type { DraftDbApi, DraftRecord } from '../../../platform/draft-db.ts';
import { h } from '../../dom.ts';
import type { AssetRuntimeProvider, DialogApi, ToastApi } from '../../types.ts';

export interface DraftZipEntry {
  name: string;
  bytes: Uint8Array;
}

export interface DraftLocalFileInfo {
  bytes: Uint8Array;
  entries: DraftZipEntry[];
  raw?: unknown;
  project: Project;
  warnings?: string[];
  name?: string;
}

export interface DraftPackResult {
  bytes: Uint8Array;
  skipped?: number;
}

/**
 * 草稿模块所需的本地文件读写桥接接口（与 fsio 解耦，装配时直接注入）。
 */
export interface DraftFsioBridge {
  readonly fileName: string;
  readonly handle: FileSystemFileHandle | null;
  readonly baseJson: string;
  readHandle(handle: FileSystemFileHandle): Promise<DraftLocalFileInfo>;
  packProject(
    project: Project,
    extraBytes?: Record<string, Uint8Array>
  ): DraftPackResult | Promise<DraftPackResult>;
  writeHandle(
    handle: FileSystemFileHandle,
    bytes: Uint8Array,
    baseJson?: string
  ): Promise<unknown>;
  loadFromBytes(bytes: Uint8Array, name?: string): Promise<unknown>;
  adoptFileName(name: string): void;
  adoptHandle(handle: FileSystemFileHandle, name?: string, baseJson?: string): void;
  setBase(json: string): void;
  downloadBytes(bytes: Uint8Array, name: string): void;
  pickZipHandle?(): Promise<FileSystemFileHandle | null>;
}

export interface DraftPrepareResult {
  record: DraftRecord;
  mode: 'draft' | 'same' | 'written';
  handle?: FileSystemFileHandle;
  entries?: DraftZipEntry[];
  restoreAssets?: boolean;
  clean?: boolean;
  savedKind?: 'file' | 'draft' | '';
  savedAt?: string;
}

export interface DraftMergeModalOptions {
  db: DraftDbApi;
  fsio: DraftFsioBridge;
  dialog: DialogApi;
  toast: ToastApi;
  onApplyRecord?: (record: DraftRecord) => void;
}

export interface DraftMergeController {
  prepare(record: DraftRecord, overrideHandle?: FileSystemFileHandle | null): Promise<DraftPrepareResult | null>;
  afterWriteback(record: DraftRecord): void;
  restoreLatestBackup(): Promise<boolean>;
  undoBackup(): Promise<boolean>;
}

type PermissionMode = 'read' | 'readwrite';

interface FileHandleWithPermission extends FileSystemFileHandle {
  queryPermission?: (desc: { mode: PermissionMode }) => Promise<PermissionState>;
  requestPermission?: (desc: { mode: PermissionMode }) => Promise<PermissionState>;
}

interface PickerAccept {
  description: string;
  accept: Record<string, string[]>;
}

type OpenFilePickerFn = (options?: {
  id?: string;
  types?: PickerAccept[];
  multiple?: boolean;
}) => Promise<FileSystemFileHandle[]>;

const PICKER_TYPES: PickerAccept[] = [
  {
    description: '时间轴项目（.zip）',
    accept: { 'application/zip': ['.zip'] },
  },
];

function nowIso(): string {
  return new Date().toISOString();
}

function errorName(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err) {
    const n = (err as { name?: unknown }).name;
    return typeof n === 'string' ? n : '';
  }
  return '';
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err ?? '未知错误');
}

function isAbortError(err: unknown): boolean {
  return errorName(err) === 'AbortError';
}

function parseProject(json: string): Project | null {
  if (!json) return null;
  try {
    return normalizeProject(JSON.parse(json)).project;
  } catch {
    return null;
  }
}

async function ensurePermission(
  handle: FileSystemFileHandle | null | undefined,
  mode: PermissionMode
): Promise<boolean> {
  if (!handle) return false;
  const hdl = handle as FileHandleWithPermission;
  if (typeof hdl.queryPermission !== 'function') return true;
  try {
    const state = await hdl.queryPermission({ mode });
    if (state === 'granted') return true;
    if (typeof hdl.requestPermission !== 'function') return false;
    const next = await hdl.requestPermission({ mode });
    return next === 'granted';
  } catch {
    return false;
  }
}

type LocalReadOutcome =
  | { ok: true; info: DraftLocalFileInfo }
  | { ok: false; reason: 'denied' | 'missing' | 'invalid' | 'unreadable'; error?: unknown };

function reasonText(reason: 'denied' | 'missing' | 'invalid' | 'unreadable', err?: unknown): string {
  if (reason === 'denied') {
    return '没有读取本地文件的权限。可能是在授权框里点了拒绝，或浏览器要求重新确认。';
  }
  if (reason === 'missing') {
    return '找不到本地文件：它可能已被移动、改名或删除。';
  }
  if (reason === 'invalid') {
    return `本地文件无法解析：${err ? errorMessage(err) : '不是有效的时间轴项目包'}`;
  }
  return `读取本地文件失败：${err ? errorMessage(err) : '未知错误'}`;
}

/**
 * 从已读取的 zip 条目里把所有 embed 素材字节恢复到运行时素材缓存中。
 */
export function restoreEmbeddedAssets(
  assets: AssetRuntimeProvider,
  project: Project,
  entries: readonly DraftZipEntry[]
): number {
  const byName = new Map<string, Uint8Array>();
  for (const entry of entries) {
    byName.set(entry.name, entry.bytes);
  }
  let restored = 0;
  for (const id of Object.keys(project.assets)) {
    if (!hasOwn(project.assets, id)) continue;
    const asset = project.assets[id];
    if (!asset || asset.mode !== 'embed' || !asset.file) continue;
    const data = byName.get(asset.file);
    if (data) {
      assets.adopt(id, data, asset.mime);
      restored++;
    }
  }
  return restored;
}

function collectExtraEmbedBytes(
  merged: Project,
  localProject: Project,
  entries: readonly DraftZipEntry[]
): Record<string, Uint8Array> {
  const byName = new Map<string, Uint8Array>();
  for (const entry of entries) {
    byName.set(entry.name, entry.bytes);
  }
  const extraBytes: Record<string, Uint8Array> = {};
  for (const id of Object.keys(merged.assets)) {
    if (!hasOwn(merged.assets, id)) continue;
    const asset = merged.assets[id];
    if (!asset || asset.mode !== 'embed') continue;
    const localAsset = hasOwn(localProject.assets, id) ? localProject.assets[id] : undefined;
    const entryName =
      (localAsset && localAsset.mode === 'embed' && localAsset.file) || asset.file || '';
    if (!entryName) continue;
    const bytes = byName.get(entryName);
    if (bytes) {
      setOwn(extraBytes, id, bytes);
    }
  }
  return extraBytes;
}

function renderValueNode(value: unknown): HTMLElement {
  if (value === undefined || value === null) {
    return h('span', { class: 'merge-empty' }, '（无）');
  }
  if (typeof value === 'string') {
    if (!value) return h('span', { class: 'merge-empty' }, '（空）');
    return h('pre', { class: 'merge-value' }, value);
  }
  if (typeof value === 'boolean') {
    return h('span', { class: 'merge-value' }, value ? '是' : '否');
  }
  return h('pre', { class: 'merge-value' }, JSON.stringify(value, null, 2));
}

function renderDiffColumns(localText: string, draftText: string): [HTMLElement, HTMLElement] {
  const diff = lineDiff(localText, draftText);
  const build = (side: MergeSide): HTMLElement => {
    const lines: HTMLElement[] = [];
    for (const item of diff) {
      if (side === 'local' && item.type === 'add') continue;
      if (side === 'draft' && item.type === 'del') continue;
      const cls =
        item.type === 'del'
          ? 'merge-diff-line is-del'
          : item.type === 'add'
            ? 'merge-diff-line is-add'
            : 'merge-diff-line';
      lines.push(h('div', { class: cls }, item.text === '' ? ' ' : item.text));
    }
    return h('div', { class: 'merge-diff' }, lines);
  };
  return [build('local'), build('draft')];
}

function createChoiceCard(
  name: string,
  value: MergeSide,
  labelText: string,
  body: HTMLElement,
  onSelect: () => void
): { card: HTMLLabelElement; radio: HTMLInputElement } {
  const radio = h('input', {
    type: 'radio',
    name,
    value,
    checked: false,
    onchange: () => {
      if (radio.checked) onSelect();
    },
  });
  const card = h(
    'label',
    {
      class: 'merge-side',
      'data-side': value,
    },
    [h('div', { class: 'merge-side-head' }, [radio, h('span', null, labelText)]), body]
  );
  return { card, radio };
}

type MergeDialogOutcome =
  | { action: 'merge'; choices: MergeChoices }
  | { action: 'overwrite'; choices: MergeChoices }
  | null;

export function createDraftMergeModal(opts: DraftMergeModalOptions): DraftMergeController {
  const { db, fsio, dialog, toast, onApplyRecord } = opts;
  let lastSkipped = 0;

  async function readLocal(handle: FileSystemFileHandle): Promise<LocalReadOutcome> {
    const ok = await ensurePermission(handle, 'read');
    if (!ok) return { ok: false, reason: 'denied' };
    try {
      const info = await fsio.readHandle(handle);
      return { ok: true, info };
    } catch (err) {
      const name = errorName(err);
      let reason: 'missing' | 'invalid' | 'unreadable' =
        name === 'NotFoundError' ? 'missing' : 'invalid';
      if (name === 'NotReadableError' || name === 'SecurityError') {
        reason = 'unreadable';
      }
      return { ok: false, reason, error: err };
    }
  }

  async function chooseLocalFile(): Promise<FileSystemFileHandle | null> {
    if (fsio.pickZipHandle) {
      return await fsio.pickZipHandle();
    }
    const picker = (globalThis as { showOpenFilePicker?: OpenFilePickerFn }).showOpenFilePicker;
    if (typeof picker !== 'function') {
      throw new Error('当前浏览器不支持文件句柄，无法重新选择本地文件');
    }
    const handles = await picker({
      id: PICKER_ID_PROJECT,
      types: PICKER_TYPES,
      multiple: false,
    });
    return handles[0] ?? null;
  }

  function askUnavailable(
    record: DraftRecord,
    reason: 'denied' | 'missing' | 'invalid' | 'unreadable',
    err?: unknown
  ): Promise<'cancel' | 'draft' | 'reselect'> {
    return dialog.open<'cancel' | 'draft' | 'reselect'>({
      title: '无法读取本地项目',
      content: [
        h(
          'p',
          { class: 'dialog-text' },
          `草稿「${record.title || '未命名项目'}」记录了本地保存位置` +
            `${record.fileName ? `（${record.fileName}）` : ''}，但${reasonText(reason, err)}`
        ),
        h(
          'p',
          { class: 'dialog-hint' },
          '可以重新选择本地 zip 再比较；也可以只恢复草稿内容（不改本地文件，缺失的素材需要重新关联）。'
        ),
      ],
      actions: [
        { label: '取消', value: 'cancel' },
        { label: '仅恢复草稿', value: 'draft' },
        { label: '重新选择本地文件', value: 'reselect', primary: true },
      ],
      dismissValue: 'cancel',
    });
  }

  async function openMergeDialog(
    record: DraftRecord,
    info: DraftLocalFileInfo,
    draftProject: Project,
    initial: MergeResult
  ): Promise<MergeDialogOutcome> {
    const conflicts = initial.conflicts;
    const changes = initial.changes;
    const choices: MergeChoices = {};
    const radioPrefix = `merge-choice-${Date.now()}`;
    const hint = h('p', { class: 'merge-warning', role: 'status' }, '');

    const conflictCards = new Map<
      string,
      { localRadio: HTMLInputElement; draftRadio: HTMLInputElement }
    >();

    let mergeBtn: HTMLButtonElement | null = null;

    const unresolvedCount = (): number => {
      let count = 0;
      for (const c of conflicts) {
        if (!hasOwn(choices, c.id)) count++;
      }
      return count;
    };

    const refreshButtons = (): void => {
      if (!mergeBtn) return;
      const n = unresolvedCount();
      mergeBtn.textContent = n > 0 ? `合并（还有 ${n} 项待选择）` : '合并并写回本地';
      mergeBtn.classList.toggle('is-waiting', n > 0);
    };

    const setAll = (side: MergeSide): void => {
      for (const c of conflicts) {
        setOwn(choices, c.id, side);
        const entry = conflictCards.get(c.id);
        if (entry) {
          entry.localRadio.checked = side === 'local';
          entry.draftRadio.checked = side === 'draft';
        }
      }
      refreshButtons();
    };

    const content = h('div', { class: 'merge-wrap' }, [
      h(
        'p',
        { class: 'dialog-text merge-lead' },
        '本地项目与草稿不一致。请选择怎样处理：合并会自动采用只有一边改过的内容，冲突逐项由你决定；也可以直接用草稿完全覆盖本地。'
      ),
      h('div', { class: 'merge-meta' }, [
        h('span', null, `本地文件：${info.name || '本地项目'}`),
        h('span', null, `草稿：${record.title || draftProject.meta.title || '未命名项目'}`),
        h('span', null, `冲突 ${conflicts.length} 项 · 自动合并 ${changes.length} 处`),
      ]),
    ]);

    if (conflicts.length > 0) {
      content.appendChild(h('div', { class: 'merge-section-title' }, '需要你决定的冲突'));
      content.appendChild(
        h('div', { class: 'merge-bulk' }, [
          h('span', { class: 'merge-bulk-label' }, '批量选择：'),
          h(
            'button',
            {
              class: 'btn btn-small',
              type: 'button',
              'data-action': 'all-local',
              onclick: () => setAll('local'),
            },
            '全部用本地'
          ),
          h(
            'button',
            {
              class: 'btn btn-small',
              type: 'button',
              'data-action': 'all-draft',
              onclick: () => setAll('draft'),
            },
            '全部用草稿'
          ),
        ])
      );

      const list = h('div', { class: 'merge-conflicts' });
      for (const c of conflicts) {
        let localBody: HTMLElement;
        let draftBody: HTMLElement;

        if (c.kind === 'field') {
          if (
            typeof c.local === 'string' &&
            typeof c.draft === 'string' &&
            (c.local.includes('\n') || c.draft.includes('\n'))
          ) {
            const [lCol, dCol] = renderDiffColumns(c.local, c.draft);
            localBody = lCol;
            draftBody = dCol;
          } else {
            localBody = renderValueNode(c.local);
            draftBody = renderValueNode(c.draft);
          }
        } else if (c.kind === 'order') {
          localBody = h('div', { class: 'merge-order' }, (c.localNames || c.local).join(' → '));
          draftBody = h('div', { class: 'merge-order' }, (c.draftNames || c.draft).join(' → '));
        } else {
          // delete / placement
          localBody = h('div', { class: 'merge-order' }, c.localName || '（无）');
          draftBody = h('div', { class: 'merge-order' }, c.draftName || '（无）');
        }

        const radioName = `${radioPrefix}-${c.id}`;
        const localChoice = createChoiceCard(radioName, 'local', '本地', localBody, () => {
          setOwn(choices, c.id, 'local');
          refreshButtons();
        });
        const draftChoice = createChoiceCard(radioName, 'draft', '草稿', draftBody, () => {
          setOwn(choices, c.id, 'draft');
          refreshButtons();
        });
        conflictCards.set(c.id, {
          localRadio: localChoice.radio,
          draftRadio: draftChoice.radio,
        });

        list.appendChild(
          h(
            'div',
            {
              class: 'merge-conflict',
              'data-conflict-id': c.id,
              'data-kind': c.kind,
            },
            [
              h('div', { class: 'merge-conflict-head' }, [
                h('span', { class: 'merge-badge' }, '冲突'),
                h('span', { class: 'merge-conflict-label' }, c.label),
              ]),
              h('div', { class: 'merge-sides' }, [localChoice.card, draftChoice.card]),
            ]
          )
        );
      }
      content.appendChild(list);
    } else {
      content.appendChild(
        h('p', { class: 'merge-clean' }, '没有冲突：两边改动的字段 / 节点互不重叠，可以直接合并写回本地。')
      );
    }

    if (changes.length > 0) {
      const autoList = h('ul', { class: 'merge-auto-list' });
      for (const ch of changes) {
        const tag = ch.source === 'local' ? '本地' : ch.source === 'draft' ? '草稿' : '双方';
        autoList.appendChild(
          h('li', { class: 'merge-auto-item' }, [
            h('span', { class: `merge-auto-tag is-${ch.source || 'both'}` }, tag),
            h('span', null, ch.label),
          ])
        );
      }
      content.appendChild(
        h('details', { class: 'merge-auto' }, [
          h('summary', null, `查看已自动合并的改动（${changes.length} 处）`),
          autoList,
        ])
      );
    }

    content.appendChild(
      h(
        'p',
        { class: 'dialog-hint merge-footnote' },
        '写回时会保留本地项目包中同 ID 的嵌入素材（图片 / 视频 / 音频）字节。写回前会自动保留一份可撤销的备份；草稿本身仍只保存文字和结构。'
      )
    );
    content.appendChild(hint);

    const chosen = await dialog.open<'cancel' | 'merge' | 'overwrite'>({
      title: '本地项目与草稿不一致',
      className: 'dialog-merge',
      wide: true,
      content,
      actions: [
        { label: '取消', value: 'cancel' },
        { label: '合并并写回本地', value: 'merge', primary: true },
        { label: '用草稿完全覆盖本地', value: 'overwrite', danger: true },
      ],
      dismissValue: 'cancel',
      onOpen: (box) => {
        mergeBtn = box.querySelector<HTMLButtonElement>('.btn-primary');
        refreshButtons();
      },
      onAction: (actionValue) => {
        if (actionValue === 'merge') {
          const n = unresolvedCount();
          if (n > 0) {
            hint.textContent = `还有 ${n} 项冲突没有选择，请为每一项选择「本地」或「草稿」，或使用上方批量选择。`;
            hint.className = 'merge-warning is-visible';
            for (const c of conflicts) {
              if (!hasOwn(choices, c.id)) {
                const entry = conflictCards.get(c.id);
                entry?.localRadio.focus();
                break;
              }
            }
            return false;
          }
          return true;
        }
        if (actionValue === 'overwrite') {
          return dialog.confirm({
            title: '完全覆盖本地项目？',
            message:
              `将用草稿内容完全覆盖本地文件${info.name ? `「${info.name}」` : ''}。` +
              '本地有而草稿里没有的修改会被覆盖掉；写回前会自动保留一份可撤销的备份。确定继续吗？',
            okLabel: '覆盖本地',
            cancelLabel: '再想想',
            danger: true,
          });
        }
        return true;
      },
    });

    if (chosen === 'merge' || chosen === 'overwrite') {
      return { action: chosen, choices };
    }
    return null;
  }

  async function prepare(
    record: DraftRecord,
    overrideHandle?: FileSystemFileHandle | null
  ): Promise<DraftPrepareResult | null> {
    const draftProject = parseProject(record.json);
    if (!draftProject) {
      return { record, mode: 'draft' };
    }

    const handle = overrideHandle ?? record.fileHandle;
    if (!handle) {
      return { record, mode: 'draft' };
    }

    const res = await readLocal(handle);
    if (!res.ok) {
      const choice = await askUnavailable(record, res.reason, res.error);
      if (choice === 'draft') {
        return { record, mode: 'draft' };
      }
      if (choice === 'reselect') {
        try {
          const nextHandle = await chooseLocalFile();
          if (!nextHandle) return null;
          return await prepare(record, nextHandle);
        } catch (err) {
          if (!isAbortError(err)) {
            toast.show(`选择本地文件失败：${errorMessage(err)}`, { kind: 'warn' });
          }
          return null;
        }
      }
      return null;
    }

    const info = res.info;
    const localProject = info.project;
    const baseProject = parseProject(record.baseJson);

    if (eqProject(localProject, draftProject)) {
      const now = nowIso();
      const same: DraftRecord = {
        ...record,
        fileHandle: handle,
        fileName: info.name || handle.name || record.fileName,
        baseJson: JSON.stringify(localProject),
        baseAt: now,
        json: JSON.stringify(localProject, null, 2),
        title: localProject.meta.title || record.title,
        dirty: false,
        manual: true,
        savedKind: 'file',
        savedAt: record.savedAt || now,
      };
      await db.put(same);
      return {
        record: same,
        mode: 'same',
        handle,
        entries: info.entries,
        restoreAssets: true,
        clean: true,
        savedKind: 'file',
        savedAt: same.savedAt,
      };
    }

    const initial = mergeProjects(baseProject, localProject, draftProject, {});
    const outcome = await openMergeDialog(record, info, draftProject, initial);
    if (!outcome) return null;

    const merged: Project =
      outcome.action === 'overwrite'
        ? structuredClone(draftProject)
        : mergeProjects(baseProject, localProject, draftProject, outcome.choices).project;

    // 从本地原包里按素材 ID 取回嵌入素材字节，写回时一并带上（绝不丢失本地图片/音视频）
    const extraBytes = collectExtraEmbedBytes(merged, localProject, info.entries);

    let packed: DraftPackResult;
    try {
      packed = await fsio.packProject(merged, extraBytes);
    } catch (err) {
      toast.show(`写回本地失败：${errorMessage(err)}；本地文件未被修改`, { kind: 'warn' });
      return null;
    }

    lastSkipped = packed.skipped ?? 0;
    const at = nowIso();
    const prev: DraftRecord = { ...record };
    const resolvedFileName = info.name || handle.name || record.fileName;

    try {
      await db.putBackup({
        at,
        fileName: resolvedFileName,
        handle,
        bytes: info.bytes,
        previousRecord: prev,
        previousKey: record.key,
      });
      await fsio.writeHandle(handle, packed.bytes, JSON.stringify(merged));
    } catch (err) {
      toast.show(`写回本地失败：${errorMessage(err)}；本地文件未被修改`, { kind: 'warn' });
      return null;
    }

    const updated: DraftRecord = {
      ...record,
      title: merged.meta.title || record.title,
      fileName: resolvedFileName,
      json: JSON.stringify(merged, null, 2),
      baseJson: JSON.stringify(merged),
      baseAt: at,
      updatedAt: at,
      savedAt: at,
      savedKind: 'file',
      manual: true,
      dirty: false,
      fileHandle: handle,
    };
    await db.put(updated);

    return {
      record: updated,
      mode: 'written',
      handle,
      entries: info.entries,
      restoreAssets: true,
      clean: true,
      savedKind: 'file',
      savedAt: at,
    };
  }

  function afterWriteback(record: DraftRecord): void {
    const name = record.fileName || '本地项目';
    let msg = `已恢复草稿并写回本地「${name}」`;
    if (lastSkipped > 0) {
      msg += `；有 ${lastSkipped} 个嵌入素材在本地原包里没有内容，未能写入`;
    }
    toast.show(msg, {
      kind: lastSkipped > 0 ? 'warn' : 'info',
      duration: WRITEBACK_TOAST_MS,
      action: {
        label: '撤销写回',
        onClick: () => {
          void restoreLatestBackup();
        },
      },
    });
  }

  async function restoreLatestBackup(): Promise<boolean> {
    try {
      const backup = await db.getBackup();
      if (!backup) {
        toast.show('没有可恢复的写回备份');
        return false;
      }

      let wrote = false;
      const handle = backup.handle;
      if (handle && typeof handle.createWritable === 'function') {
        const permitted = await ensurePermission(handle, 'readwrite');
        if (permitted) {
          try {
            await fsio.writeHandle(handle, backup.bytes);
            wrote = true;
          } catch {
            wrote = false;
          }
        }
      }

      if (!wrote) {
        fsio.downloadBytes(backup.bytes, backup.fileName || '写回前备份.zip');
        toast.show('原本地文件已无法访问，已下载写回前备份；草稿记录未改动', {
          kind: 'warn',
        });
        return false;
      }

      const prev = backup.previousRecord;
      if (prev) {
        await db.put(prev);
      }
      await db.clearBackup();
      if (prev && onApplyRecord) {
        onApplyRecord(prev);
      }
      toast.show('已恢复写回前的本地文件与草稿记录');
      return true;
    } catch (err) {
      toast.show(`恢复写回前备份失败：${errorMessage(err)}`, { kind: 'warn' });
      return false;
    }
  }

  return {
    prepare,
    afterWriteback,
    restoreLatestBackup,
    undoBackup: restoreLatestBackup,
  };
}
