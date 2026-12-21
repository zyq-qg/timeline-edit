import {
  applyMarkdownImportToStore,
  collectMediaRefs,
  exportMarkdown,
  formatTargetLocation,
  guessMime,
  inspectMarkdownZipEntries,
  precheckMarkdownExport,
  prepareMarkdownImport,
  readZip,
  type CollectedMediaRef,
  type EmbeddedAssetPayload,
  type ImportMediaFileInput,
  type ImportMediaStrategy,
  type MarkdownArchiveSource,
  type MarkdownExportLinkWarning,
  type PackedMarkdownExportResult,
  type PreparedMarkdownImport,
  type TimelineStore,
} from '../../../core/index.ts';
import { h, type DomChild } from '../../dom.ts';
import type { AssetRuntimeProvider, DialogApi, ToastApi } from '../../types.ts';

const IMPORT_ACCEPT = '.md,.markdown,.zip,text/markdown,application/zip';
const MAX_PRECHECK_ROUNDS = 300;

export interface ExportSelectionState {
  axisIds: string[];
  explicitPageIds: string[];
}

export interface MarkdownExportOutcome {
  result: PackedMarkdownExportResult;
  fileName: string;
}

export interface MarkdownImportOutcome {
  imported: PreparedMarkdownImport;
  warnings: string[];
}

export interface MarkdownUiOptions {
  store: TimelineStore;
  assets: AssetRuntimeProvider;
  dialog: DialogApi;
  toast: ToastApi;
  confirmDiscard: (what: string) => Promise<boolean>;
  onProjectReplaced?: () => void;
  /** 可选：自定义导入文件选择器 */
  pickImportFiles?: () => Promise<File[]>;
  /** 可选：自定义本地媒体文件选择器 */
  pickMediaFiles?: () => Promise<File[]>;
}

export interface MarkdownUiApi {
  openEntryModal(): Promise<void>;
  openExportModal(initial?: ExportSelectionState): Promise<MarkdownExportOutcome | null>;
  openImportFlow(): Promise<Array<MarkdownImportOutcome | null> | null>;
  importFiles(files: readonly File[]): Promise<Array<MarkdownImportOutcome | null> | null>;
}

interface BareMarkdownItem {
  name: string;
  title: string;
  text: string;
}

interface TimelineTargetChoice {
  createNewPage: boolean;
  targetPageId?: string;
  newPageTitle?: string;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? '未知错误');
}

function toBlobPart(bytes: Uint8Array): BlobPart {
  if (bytes.buffer instanceof ArrayBuffer) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  return bytes.slice();
}

function downloadBytes(bytes: Uint8Array, name: string, mime: string): void {
  const blob = new Blob([toBlobPart(bytes)], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 2000);
}

function readTextFile(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`读取文件「${file.name}」失败`));
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.readAsText(file);
  });
}

function readBytesFile(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return file.arrayBuffer().then((buf) => new Uint8Array(buf));
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`读取文件「${file.name}」失败`));
    reader.onload = () => {
      const res = reader.result;
      if (res instanceof ArrayBuffer) {
        resolve(new Uint8Array(res));
      } else {
        reject(new Error(`读取文件「${file.name}」失败`));
      }
    };
    reader.readAsArrayBuffer(file);
  });
}

function pickFilesWithInput(opts: { accept?: string; multiple?: boolean }): Promise<File[]> {
  return new Promise<File[]>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = Boolean(opts.multiple);
    if (opts.accept) {
      input.accept = opts.accept;
    }
    input.style.display = 'none';
    document.body.appendChild(input);

    let finished = false;
    const finish = (files: File[]): void => {
      if (finished) return;
      finished = true;
      window.removeEventListener('focus', onFocus);
      if (input.parentNode) {
        input.parentNode.removeChild(input);
      }
      resolve(files);
    };
    const onFocus = (): void => {
      window.setTimeout(() => finish([]), 300);
    };

    input.addEventListener('change', () => {
      finish(Array.from(input.files ?? []));
    });
    input.addEventListener('cancel', () => {
      finish([]);
    });
    window.addEventListener('focus', onFocus);
    input.click();
  });
}

function joinLines(lines: readonly string[]): DomChild {
  const out: DomChild[] = [];
  lines.forEach((line, idx) => {
    if (idx > 0) out.push(h('br'));
    out.push(line);
  });
  return out;
}

function formatWarningLine(w: MarkdownExportLinkWarning): string {
  const link = w.link;
  const label =
    link.label || (link.type === 'node' ? `→ ${w.targetTitle}` : link.target || '');

  let locationText: string;
  if (w.kind === 'broken-node') {
    locationText = '不存在的节点';
  } else if (link.type === 'axis') {
    locationText = formatTargetLocation({
      kind: 'axis',
      title: w.targetAxisTitle || w.targetTitle,
      axisTitle: w.targetAxisTitle,
      pageTitle: w.targetPageTitle,
    });
  } else {
    locationText = formatTargetLocation({
      kind: 'node',
      title: w.targetTitle,
      axisTitle: w.targetAxisTitle,
      pageTitle: w.targetPageTitle,
      unfiled: w.targetUnfiled,
    });
  }

  const reason =
    w.kind === 'deep-target'
      ? '目标已降级为正文，无法生成链接'
      : w.kind === 'broken-node'
        ? '目标节点不存在'
        : '目标不在本次导出范围内';

  return `《${w.sourceAxisTitle}》的节点「${w.sourceTitle}」：链接「${label}」→ ${locationText}（${reason}）`;
}

const MEDIA_KIND_LABEL: Record<CollectedMediaRef['kind'], string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  file: '文件',
};

/**
 * Markdown 导入与导出界面流程控制器。
 */
export function createMarkdownUi(opts: MarkdownUiOptions): MarkdownUiApi {
  const { store, assets, dialog, toast, confirmDiscard, onProjectReplaced } = opts;

  const chooseImportFiles =
    opts.pickImportFiles ??
    (() => pickFilesWithInput({ accept: IMPORT_ACCEPT, multiple: true }));

  const chooseMediaFiles =
    opts.pickMediaFiles ?? (() => pickFilesWithInput({ multiple: true }));

  function adoptEmbeddedAssets(embeddedAssets: ReadonlyMap<string, EmbeddedAssetPayload>): void {
    for (const [assetId, payload] of embeddedAssets.entries()) {
      assets.adopt(assetId, payload.bytes, payload.mime);
    }
  }

  function selectFirstImported(imported: PreparedMarkdownImport): void {
    const firstPage = imported.pages[0];
    if (!firstPage) return;
    let firstAxisId: string | null = null;
    let firstNodeId: string | null = null;
    for (const axis of firstPage.axes) {
      firstAxisId = axis.id;
      if (axis.nodes.length > 0 && axis.nodes[0]) {
        firstNodeId = axis.nodes[0];
      }
      break;
    }
    if (firstNodeId) {
      store.select(firstNodeId);
    } else if (firstAxisId) {
      store.select(null, firstAxisId);
    }
  }

  function reportImport(
    imported: PreparedMarkdownImport,
    title: string,
    extraWarnings?: readonly string[]
  ): Promise<MarkdownImportOutcome> {
    const stats = imported.stats;
    const summary =
      `导入 ${stats.pages} 个页面 / ${stats.axes} 条时间轴 / ${stats.nodes} 个节点` +
      (stats.media > 0 ? ` / ${stats.media} 个媒体` : '');
    const warnings = [...imported.warnings, ...(extraWarnings ?? [])];
    if (warnings.length > 0) {
      return dialog
        .alert({
          title: 'Markdown 已导入',
          message: joinLines([title, summary, '', ...warnings]),
        })
        .then(() => ({ imported, warnings }));
    }
    toast.show(`${title}：${summary}`);
    return Promise.resolve({ imported, warnings: [] });
  }

  /* ------------------------------------------------------------------ */
  /* 入口弹窗                                                            */
  /* ------------------------------------------------------------------ */

  async function openEntryModal(): Promise<void> {
    const choice = await dialog.open<'import' | 'export' | null>({
      title: 'Markdown',
      content: [
        h(
          'p',
          { class: 'dialog-text' },
          'Markdown 可以在时间轴和 Markdown 文档之间互相转换。请选择要进行的操作：'
        ),
        h(
          'p',
          { class: 'dialog-hint' },
          joinLines([
            '导出：单条时间轴导出为一个 md（有媒体时打包成 zip）；整页或多条时间轴导出为文件夹结构的 zip。',
            '导入：支持 .md 文件和本工具导出的 .zip。',
          ])
        ),
      ],
      actions: [
        { label: '取消', value: null },
        { label: '导入 Markdown', value: 'import' },
        { label: '导出 Markdown', value: 'export', primary: true },
      ],
      dismissValue: null,
    });

    if (choice === 'import') {
      await openImportFlow();
    } else if (choice === 'export') {
      await openExportModal();
    }
  }

  /* ------------------------------------------------------------------ */
  /* 导出流程                                                            */
  /* ------------------------------------------------------------------ */

  function defaultExportState(): ExportSelectionState {
    const page = store.activePage();
    return {
      axisIds: page.axes.map((axis) => axis.id),
      explicitPageIds: [page.id],
    };
  }

  function showExportSelectionDialog(state: ExportSelectionState): Promise<'go' | null> {
    const project = store.project;
    const axisSet = new Set(state.axisIds);
    const explicitSet = new Set(state.explicitPageIds);
    const tree = h('div', { class: 'md-tree' });
    const countText = h('p', { class: 'dialog-hint' });
    let nextBtn: HTMLButtonElement | null = null;

    const commitState = (): void => {
      state.axisIds = Array.from(axisSet);
      state.explicitPageIds = Array.from(explicitSet);
      const count = axisSet.size;
      countText.textContent =
        count > 0 ? `已选 ${count} 条时间轴` : '请至少选择一条时间轴';
      if (nextBtn) {
        nextBtn.disabled = count === 0;
      }
    };

    let totalUnfiled = 0;
    for (const page of project.pages) {
      totalUnfiled += page.unfiled.length;
      const axisBoxes: HTMLInputElement[] = [];
      const pageBox = h('input', {
        type: 'checkbox',
        'data-page-id': page.id,
        disabled: page.axes.length === 0,
      });

      const syncPage = (): void => {
        if (page.axes.length === 0) {
          pageBox.checked = false;
          pageBox.indeterminate = false;
          return;
        }
        const selectedCount = page.axes.filter((axis) => axisSet.has(axis.id)).length;
        const all = selectedCount === page.axes.length;
        pageBox.checked = all;
        pageBox.indeterminate = selectedCount > 0 && !all;
        for (const box of axisBoxes) {
          const aid = box.getAttribute('data-axis-id') ?? '';
          box.checked = axisSet.has(aid);
        }
      };

      pageBox.addEventListener('change', () => {
        if (pageBox.checked) {
          for (const axis of page.axes) {
            axisSet.add(axis.id);
          }
          if (page.axes.length > 0) {
            explicitSet.add(page.id);
          }
        } else {
          for (const axis of page.axes) {
            axisSet.delete(axis.id);
          }
          explicitSet.delete(page.id);
        }
        syncPage();
        commitState();
      });

      const axisList = h(
        'div',
        { class: 'md-axes' },
        page.axes.map((axis) => {
          const box = h('input', {
            type: 'checkbox',
            'data-axis-id': axis.id,
          });
          axisBoxes.push(box);
          box.addEventListener('change', () => {
            if (box.checked) {
              axisSet.add(axis.id);
            } else {
              axisSet.delete(axis.id);
              explicitSet.delete(page.id);
            }
            const allSelected =
              page.axes.length > 0 && page.axes.every((a) => axisSet.has(a.id));
            if (!allSelected) {
              explicitSet.delete(page.id);
            }
            syncPage();
            commitState();
          });
          return h('label', { class: 'check md-axis' }, [
            box,
            h('span', null, `${axis.title}（${axis.nodes.length} 个顶层节点）`),
          ]);
        })
      );

      tree.appendChild(
        h('div', { class: 'md-page' }, [
          h('label', { class: 'check md-page-title' }, [
            pageBox,
            h('span', null, `页面：${page.title}`),
          ]),
          axisList,
        ])
      );
      syncPage();
    }

    const content: DomChild[] = [
      h('p', { class: 'dialog-text' }, '勾选要导出的页面或时间轴（可以跨页面多选）：'),
      tree,
      countText,
    ];
    if (totalUnfiled > 0) {
      content.push(
        h(
          'p',
          { class: 'dialog-hint' },
          `提示：当前项目有 ${totalUnfiled} 个未归类节点，不属于任何时间轴，不参与导出。`
        )
      );
    }
    content.push(
      h(
        'p',
        { class: 'dialog-hint' },
        joinLines([
          '只勾一条时间轴：导出单个 md；这条时间轴有媒体时改为下载 zip（根目录是 md 和 assets/）。',
          '勾选整页或同页多条时间轴：下载页面文件夹结构的 zip；勾选多个页面：最外层再加一个项目文件夹。',
        ])
      )
    );

    return dialog.open<'go' | null>({
      title: '导出 Markdown',
      wide: true,
      content,
      actions: [
        { label: '取消', value: null },
        { label: '下一步', value: 'go', primary: true, disabled: axisSet.size === 0 },
      ],
      dismissValue: null,
      onOpen: (box) => {
        nextBtn = box.querySelector<HTMLButtonElement>('.dialog-actions .btn-primary');
        commitState();
      },
      onAction: (val) => {
        if (val === 'go' && axisSet.size === 0) {
          toast.show('至少要勾选一条时间轴', { kind: 'warn' });
          return false;
        }
        return undefined;
      },
    });
  }

  function showPreflightDialog(
    warnings: readonly MarkdownExportLinkWarning[],
    expandableIds: readonly string[]
  ): Promise<'cancel' | 'downgrade' | 'expand'> {
    const list = h(
      'ul',
      { class: 'md-warning-list' },
      warnings.map((w) => h('li', null, formatWarningLine(w)))
    );

    const actions: Array<{
      label: string;
      value: 'cancel' | 'downgrade' | 'expand';
      primary?: boolean;
    }> = [
      { label: '取消，返回选择', value: 'cancel' },
      { label: '仍然导出', value: 'downgrade', primary: expandableIds.length === 0 },
    ];
    if (expandableIds.length > 0) {
      actions.push({
        label: '一并导出目标所在的时间轴',
        value: 'expand',
        primary: true,
      });
    }

    return dialog.open<'cancel' | 'downgrade' | 'expand'>({
      title: '有链接指向导出范围之外',
      wide: true,
      content: [
        h(
          'p',
          { class: 'dialog-text' },
          '下面这些链接的目标不在本次导出范围内（或被降级为正文）。请选择处理方式：'
        ),
        list,
        h(
          'p',
          { class: 'dialog-hint' },
          joinLines([
            '仍然导出：这些链接会变成「〔失效链接：…〕」文本，不会留下死链。',
            '一并导出：自动把目标所在的时间轴（以及它所在的页面）加入本次导出，然后重新检查。',
          ])
        ),
      ],
      actions,
      dismissValue: 'cancel',
    });
  }

  async function runExportFlow(
    initial: ExportSelectionState
  ): Promise<MarkdownExportOutcome | 'back' | null> {
    const project = store.project;
    let selectedAxisIds = [...initial.axisIds];
    const explicitPageIds = [...initial.explicitPageIds];
    let rounds = 0;

    while (rounds++ <= MAX_PRECHECK_ROUNDS) {
      let precheck;
      try {
        precheck = precheckMarkdownExport(project, selectedAxisIds, { explicitPageIds });
      } catch (err) {
        await dialog.alert({ title: '导出失败', message: errorMessage(err) });
        return null;
      }

      if (precheck.warnings.length === 0) {
        break;
      }

      const currentSet = new Set(selectedAxisIds);
      const expandable = precheck.addAxisIds.filter((id) => !currentSet.has(id));
      const choice = await showPreflightDialog(precheck.warnings, expandable);

      if (choice === 'cancel') {
        return 'back';
      }
      if (choice === 'expand' && expandable.length > 0) {
        selectedAxisIds = [...selectedAxisIds, ...expandable];
        continue;
      }
      break;
    }

    if (rounds > MAX_PRECHECK_ROUNDS) {
      await dialog.alert({ title: '导出失败', message: '链接关系过于复杂，无法完成预检' });
      return null;
    }

    let result: PackedMarkdownExportResult;
    try {
      result = await exportMarkdown(
        project,
        selectedAxisIds,
        (assetId) => assets.bytesOf(assetId),
        { explicitPageIds }
      );
    } catch (err) {
      await dialog.alert({ title: '导出失败', message: errorMessage(err) });
      return null;
    }

    try {
      if (result.kind === 'zip') {
        downloadBytes(result.bytes, result.fileName, 'application/zip');
      } else {
        const mdBytes = new TextEncoder().encode(result.text);
        downloadBytes(mdBytes, result.fileName, 'text/markdown;charset=utf-8');
      }
    } catch (err) {
      await dialog.alert({ title: '导出失败', message: errorMessage(err) });
      return null;
    }

    const lines: string[] = [
      `已下载 ${result.fileName}（${result.stats.pages} 个页面 / ${result.stats.axes} 条时间轴 / ${result.stats.nodes} 个节点）`,
      ...result.notes,
      ...result.warnings.filter((w): w is string => typeof w === 'string'),
    ];
    if (lines.length > 1) {
      await dialog.alert({
        title: 'Markdown 已导出',
        message: joinLines(lines),
      });
    } else {
      toast.show(
        `已导出 ${result.fileName}（${result.stats.axes} 条时间轴，${result.stats.nodes} 个节点）`
      );
    }

    return { result, fileName: result.fileName };
  }

  async function openExportModal(
    initial?: ExportSelectionState
  ): Promise<MarkdownExportOutcome | null> {
    const state: ExportSelectionState = initial
      ? {
          axisIds: [...initial.axisIds],
          explicitPageIds: [...initial.explicitPageIds],
        }
      : defaultExportState();

    for (;;) {
      const action = await showExportSelectionDialog(state);
      if (action !== 'go') return null;
      if (state.axisIds.length === 0) {
        toast.show('至少要勾选一条时间轴', { kind: 'warn' });
        continue;
      }
      const outcome = await runExportFlow(state);
      if (outcome === 'back') continue;
      return outcome;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 导入流程                                                            */
  /* ------------------------------------------------------------------ */

  function askMediaChoice(
    refs: readonly CollectedMediaRef[]
  ): Promise<'import' | 'downgrade' | null> {
    const list = h(
      'ul',
      { class: 'md-warning-list' },
      refs.map((ref) =>
        h(
          'li',
          null,
          `${MEDIA_KIND_LABEL[ref.kind]}：${ref.caption || '（无图注）'} → ${ref.dest}（节点「${ref.nodeTitle}」）`
        )
      )
    );
    return dialog.open<'import' | 'downgrade' | null>({
      title: '导入 Markdown · 发现媒体',
      wide: true,
      content: [
        h(
          'p',
          { class: 'dialog-text' },
          `这段 Markdown 里有 ${refs.length} 个媒体引用。要把目标文件一并导入，还是把它们保留为普通正文？`
        ),
        list,
        h(
          'p',
          { class: 'dialog-hint' },
          joinLines([
            '一并导入：需要选择对应的本地目标文件（按文件名匹配）；远程地址离线无法获取，会保留为正文。',
            '降级为普通正文：原始 Markdown 文本原样留在节点正文里，不创建媒体。',
          ])
        ),
      ],
      actions: [
        { label: '取消', value: null },
        { label: '降级为普通正文', value: 'downgrade' },
        { label: '选择目标文件并导入', value: 'import', primary: true },
      ],
      dismissValue: null,
    });
  }

  async function readPickedMediaMap(): Promise<Map<string, ImportMediaFileInput> | null> {
    const picked = await chooseMediaFiles();
    if (picked.length === 0) return null;
    const map = new Map<string, ImportMediaFileInput>();
    for (const file of picked) {
      const bytes = await readBytesFile(file);
      const entry: ImportMediaFileInput = {
        name: file.name,
        bytes,
        mime: file.type || guessMime(file.name),
      };
      map.set(file.name.toLowerCase(), entry);
    }
    return map;
  }

  async function askTimelineTarget(
    titles: readonly string[]
  ): Promise<TimelineTargetChoice | null> {
    const pages = store.project.pages;
    const activeId = store.activePage().id;
    const defaultNewTitle = titles.length === 1 && titles[0] ? titles[0] : store.nextPageTitle();
    const targetState: {
      mode: 'existing' | 'new';
      selectedPageId: string;
      newTitle: string;
    } = {
      mode: 'existing',
      selectedPageId: activeId,
      newTitle: defaultNewTitle,
    };

    const existingRadio = h('input', {
      type: 'radio',
      name: 'md-target',
      value: 'existing',
      checked: true,
    });
    const newRadio = h('input', {
      type: 'radio',
      name: 'md-target',
      value: 'new',
    });

    const select = h(
      'select',
      { class: 'select', id: 'md-target-page' },
      pages.map((page) => h('option', { value: page.id }, page.title))
    );
    select.value = activeId;

    const input = h('input', {
      class: 'input',
      type: 'text',
      id: 'md-new-page-title',
      value: defaultNewTitle,
      placeholder: '新页面名称',
    });

    existingRadio.addEventListener('change', () => {
      if (existingRadio.checked) targetState.mode = 'existing';
    });
    newRadio.addEventListener('change', () => {
      if (newRadio.checked) targetState.mode = 'new';
    });
    select.addEventListener('change', () => {
      targetState.selectedPageId = select.value;
    });
    select.addEventListener('focus', () => {
      existingRadio.checked = true;
      targetState.mode = 'existing';
    });
    input.addEventListener('input', () => {
      targetState.newTitle = input.value;
    });
    input.addEventListener('focus', () => {
      newRadio.checked = true;
      targetState.mode = 'new';
    });

    const titleText = titles.map((t) => `《${t}》`).join('、');
    const action = await dialog.open<'go' | null>({
      title: '导入 Markdown · 时间轴',
      wide: true,
      content: [
        h(
          'p',
          { class: 'dialog-text' },
          `检测到时间轴级 Markdown：${titleText}。请选择放置位置：`
        ),
        h('div', { class: 'choice-list md-target-options' }, [
          h('div', { class: 'md-target-row' }, [
            h('label', { class: 'check' }, [existingRadio, h('span', null, '添加到已有页面')]),
            select,
          ]),
          h('div', { class: 'md-target-row' }, [
            h('label', { class: 'check' }, [newRadio, h('span', null, '新建页面并建立时间轴')]),
            input,
          ]),
        ]),
        h('p', { class: 'dialog-hint' }, '导入内容会追加到当前项目，可以按 Ctrl+Z 一步撤销。'),
      ],
      actions: [
        { label: '取消', value: null },
        { label: '导入', value: 'go', primary: true },
      ],
      dismissValue: null,
    });

    if (action !== 'go') return null;
    if (targetState.mode === 'new') {
      return {
        createNewPage: true,
        newPageTitle: targetState.newTitle.trim() || defaultNewTitle,
      };
    }
    const targetPage = store.findPage(targetState.selectedPageId) ?? store.activePage();
    return {
      createNewPage: false,
      targetPageId: targetPage.id,
    };
  }

  async function handleArchive(
    source: MarkdownArchiveSource
  ): Promise<MarkdownImportOutcome | null> {
    const axisCount = source.pages.reduce((sum, p) => sum + p.axes.length, 0);

    if (source.level === 'project') {
      const choice = await dialog.open<'open' | 'append' | null>({
        title: '导入 Markdown · 项目',
        wide: true,
        content: [
          h(
            'p',
            { class: 'dialog-text' },
            `检测到项目级 Markdown《${source.title}》，包含 ${source.pages.length} 个页面、${axisCount} 条时间轴。`
          ),
          h(
            'p',
            { class: 'dialog-text' },
            '可以打开此项目（替换当前项目），也可以把这个项目中的页面追加到当前项目。'
          ),
        ],
        actions: [
          { label: '取消', value: null },
          { label: '追加页面到当前项目', value: 'append' },
          { label: '打开此项目', value: 'open', primary: true },
        ],
        dismissValue: null,
      });
      if (!choice) return null;

      if (choice === 'open') {
        if (store.isDirty()) {
          const ok = await confirmDiscard('打开导入的项目');
          if (!ok) return null;
        }
        const prepared = prepareMarkdownImport(source, {});
        assets.clear();
        adoptEmbeddedAssets(prepared.embeddedAssets);
        const applied = applyMarkdownImportToStore(store, prepared, {
          mode: 'replace',
          projectTitle: source.title,
        });
        onProjectReplaced?.();
        return reportImport(prepared, `已打开项目《${source.title}》`, applied.warnings.slice(prepared.warnings.length));
      }

      const prepared = prepareMarkdownImport(source, {});
      adoptEmbeddedAssets(prepared.embeddedAssets);
      applyMarkdownImportToStore(store, prepared, {
        mode: 'append',
        createNewPage: true,
        undoLabel: '导入 Markdown 项目',
      });
      selectFirstImported(prepared);
      return reportImport(prepared, `已把项目《${source.title}》的页面追加到当前项目`);
    }

    if (source.level === 'page') {
      const choice = await dialog.open<'append' | null>({
        title: '导入 Markdown · 页面',
        wide: true,
        content: [
          h(
            'p',
            { class: 'dialog-text' },
            `检测到页面级 Markdown《${source.title}》，包含 ${axisCount} 条时间轴。`
          ),
          h('p', { class: 'dialog-text' }, '是否将此页面追加到当前项目？'),
        ],
        actions: [
          { label: '取消', value: null },
          { label: '追加页面', value: 'append', primary: true },
        ],
        dismissValue: null,
      });
      if (choice !== 'append') return null;

      const prepared = prepareMarkdownImport(source, {});
      adoptEmbeddedAssets(prepared.embeddedAssets);
      applyMarkdownImportToStore(store, prepared, {
        mode: 'append',
        createNewPage: true,
        undoLabel: '导入 Markdown 页面',
      });
      selectFirstImported(prepared);
      return reportImport(prepared, `已把页面《${source.title}》追加到当前项目`);
    }

    const firstAxes = source.pages[0]?.axes ?? [];
    const axisTitles = firstAxes.map((axis) => axis.title);
    const target = await askTimelineTarget(axisTitles);
    if (!target) return null;

    const prepared = prepareMarkdownImport(source, {});
    adoptEmbeddedAssets(prepared.embeddedAssets);
    applyMarkdownImportToStore(store, prepared, {
      mode: 'append',
      createNewPage: target.createNewPage,
      targetPageId: target.targetPageId,
      newPageTitle: target.newPageTitle,
      undoLabel: '导入 Markdown 时间轴',
    });
    selectFirstImported(prepared);
    const labelTitle = axisTitles[0] ?? source.title;
    return reportImport(prepared, `已导入时间轴《${labelTitle}》`);
  }

  async function handleBareMarkdowns(
    items: readonly BareMarkdownItem[]
  ): Promise<MarkdownImportOutcome | null> {
    const refs: CollectedMediaRef[] = [];
    for (const item of items) {
      refs.push(...collectMediaRefs(item.text));
    }

    let mediaStrategy: ImportMediaStrategy = 'embed';
    let mediaFiles: Map<string, ImportMediaFileInput> | undefined;

    if (refs.length > 0) {
      const mediaChoice = await askMediaChoice(refs);
      if (!mediaChoice) return null;
      if (mediaChoice === 'downgrade') {
        mediaStrategy = 'downgrade';
      } else {
        const picked = await readPickedMediaMap();
        if (!picked) return null;
        mediaStrategy = 'embed';
        mediaFiles = picked;
      }
    }

    const target = await askTimelineTarget(items.map((item) => item.title));
    if (!target) return null;

    const source: MarkdownArchiveSource = {
      level: 'axis',
      title: items.length === 1 && items[0] ? items[0].title : '导入的时间轴',
      pages: [
        {
          title: '',
          axes: items.map((item) => ({
            title: item.title,
            path: `${item.title}.md`,
            text: item.text,
            assets: {},
          })),
        },
      ],
      warnings: [],
    };

    const prepared = prepareMarkdownImport(source, {
      bodyMedia: true,
      mediaStrategy,
      mediaFiles,
    });
    adoptEmbeddedAssets(prepared.embeddedAssets);
    applyMarkdownImportToStore(store, prepared, {
      mode: 'append',
      createNewPage: target.createNewPage,
      targetPageId: target.targetPageId,
      newPageTitle: target.newPageTitle,
      undoLabel: '导入 Markdown 时间轴',
    });
    selectFirstImported(prepared);

    const summaryTitle =
      items.length === 1 && items[0]
        ? `已导入时间轴《${items[0].title}》`
        : `已导入 ${items.length} 条时间轴`;
    return reportImport(prepared, summaryTitle);
  }

  async function importFiles(
    files: readonly File[]
  ): Promise<Array<MarkdownImportOutcome | null> | null> {
    if (files.length === 0) return null;

    const mdFiles: File[] = [];
    const zipFiles: File[] = [];
    for (const file of files) {
      const lower = file.name.toLowerCase();
      if (/\.(md|markdown)$/.test(lower)) {
        mdFiles.push(file);
      } else if (/\.zip$/.test(lower)) {
        zipFiles.push(file);
      }
    }

    if (mdFiles.length === 0 && zipFiles.length === 0) {
      await dialog.alert({
        title: '导入 Markdown',
        message: '请选择 .md 或 .zip 文件',
      });
      return null;
    }

    const results: Array<MarkdownImportOutcome | null> = [];

    for (const zipFile of zipFiles) {
      try {
        const bytes = await readBytesFile(zipFile);
        const entries = await readZip(bytes);
        const source = inspectMarkdownZipEntries(entries);
        results.push(await handleArchive(source));
      } catch (err) {
        await dialog.alert({
          title: '导入 Markdown 失败',
          message: `「${zipFile.name}」：${errorMessage(err)}`,
        });
      }
    }

    if (mdFiles.length > 0) {
      const items: BareMarkdownItem[] = [];
      for (const mdFile of mdFiles) {
        try {
          const text = await readTextFile(mdFile);
          const title = (mdFile.name || '未命名时间轴').replace(/\.(md|markdown)$/i, '');
          items.push({ name: mdFile.name, title, text });
        } catch (err) {
          await dialog.alert({
            title: '导入 Markdown 失败',
            message: `「${mdFile.name}」：${errorMessage(err)}`,
          });
        }
      }
      if (items.length > 0) {
        results.push(await handleBareMarkdowns(items));
      }
    }

    return results;
  }

  async function openImportFlow(): Promise<Array<MarkdownImportOutcome | null> | null> {
    const files = await chooseImportFiles();
    if (files.length === 0) return null;
    return await importFiles(files);
  }

  return {
    openEntryModal,
    openExportModal,
    openImportFlow,
    importFiles,
  };
}
