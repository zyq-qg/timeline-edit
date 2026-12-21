import {
  CONNECTOR_STYLES,
  connectorStyle,
  formatCombo,
  formatTime,
  type ShortcutActionId,
  type ShortcutBindings,
  type StoreChangeInfo,
  type TimelineStore,
} from '../../core/index.ts';
import { clear, h } from '../dom.ts';
import type { AssetRuntimeProvider } from '../types.ts';

export interface TopbarStatusOptions {
  store: TimelineStore;
  assets: AssetRuntimeProvider;
  getFileName: () => string;
  getDraftSavedHint?: () => string;
  getShortcuts: () => ShortcutBindings;
  getZoomPercent: () => number;
}

export interface TopbarStatusApi {
  render(info?: StoreChangeInfo): void;
  syncShortcutTitles(): void;
}

/**
 * 顶栏状态与底部状态栏同步器：
 * 负责项目名、撤销/重做按钮状态与文案、视图方向、连接线样式、缩放百分比、
 * 所有顶栏按钮动态快捷键提示，以及 `#status` 汇总文案与 `.is-dirty` 标记。
 */
export function createTopbarAndStatus(opts: TopbarStatusOptions): TopbarStatusApi {
  const { store, assets, getFileName, getDraftSavedHint, getShortcuts, getZoomPercent } = opts;

  const projectNameEl = document.getElementById('project-name');
  const btnNew = document.getElementById('btn-new') as HTMLButtonElement | null;
  const btnOpen = document.getElementById('btn-open') as HTMLButtonElement | null;
  const btnSave = document.getElementById('btn-save') as HTMLButtonElement | null;
  const btnSaveAs = document.getElementById('btn-save-as') as HTMLButtonElement | null;
  const btnDrafts = document.getElementById('btn-drafts') as HTMLButtonElement | null;
  const btnUndo = document.getElementById('btn-undo') as HTMLButtonElement | null;
  const btnRedo = document.getElementById('btn-redo') as HTMLButtonElement | null;
  const btnSearch = document.getElementById('btn-search') as HTMLButtonElement | null;
  const btnVertical = document.getElementById('btn-vertical') as HTMLButtonElement | null;
  const btnHorizontal = document.getElementById('btn-horizontal') as HTMLButtonElement | null;
  const selConnector = document.getElementById('sel-connector') as HTMLSelectElement | null;
  const btnZoomOut = document.getElementById('btn-zoom-out') as HTMLButtonElement | null;
  const btnZoomIn = document.getElementById('btn-zoom-in') as HTMLButtonElement | null;
  const btnZoomReset = document.getElementById('btn-zoom-reset') as HTMLButtonElement | null;
  const btnHelp = document.getElementById('btn-help') as HTMLButtonElement | null;
  const btnPrint = document.getElementById('btn-print') as HTMLButtonElement | null;
  const statusEl = document.getElementById('status');

  // 初始化连接线下拉选项
  if (selConnector) {
    clear(selConnector);
    for (const style of CONNECTOR_STYLES) {
      selConnector.appendChild(h('option', { value: style.id }, style.label));
    }
  }

  let lastInfo: Pick<
    StoreChangeInfo,
    'canUndo' | 'canRedo' | 'dirty' | 'undoLabel' | 'redoLabel'
  > = {
    canUndo: store.canUndo(),
    canRedo: store.canRedo(),
    dirty: store.isDirty(),
    undoLabel: '',
    redoLabel: '',
  };

  function shortcutText(id: ShortcutActionId): string {
    const combo = getShortcuts()[id];
    return combo ? formatCombo(combo) : '';
  }

  function withShortcut(base: string, id: ShortcutActionId): string {
    const t = shortcutText(id);
    return t ? `${base}（${t}）` : base;
  }

  function syncUndoRedoTitles(): void {
    if (btnUndo) {
      const undoBase =
        lastInfo.canUndo && lastInfo.undoLabel
          ? `撤销「${lastInfo.undoLabel}」`
          : '撤销';
      btnUndo.title = withShortcut(undoBase, 'edit.undo');
    }
    if (btnRedo) {
      const redoBase =
        lastInfo.canRedo && lastInfo.redoLabel
          ? `重做「${lastInfo.redoLabel}」`
          : '重做';
      btnRedo.title = withShortcut(redoBase, 'edit.redo');
    }
  }

  function syncZoomLabel(): void {
    if (!btnZoomReset) return;
    const percent = Math.round(getZoomPercent());
    btnZoomReset.textContent = `${percent}%`;
    const key = shortcutText('zoom.reset');
    if (percent === 100) {
      btnZoomReset.title = key ? `当前 100%（${key} 恢复）` : '当前 100%';
    } else {
      btnZoomReset.title = key
        ? `当前 ${percent}%，点一下恢复 100%（${key}）`
        : `当前 ${percent}%，点一下恢复 100%`;
    }
  }

  function syncShortcutTitles(): void {
    if (btnNew) btnNew.title = withShortcut('新建项目', 'project.new');
    if (btnOpen) btnOpen.title = withShortcut('打开本地项目', 'project.open');
    if (btnSave) btnSave.title = withShortcut('保存', 'project.save');
    if (btnSaveAs) btnSaveAs.title = withShortcut('另存为', 'project.saveAs');
    if (btnDrafts) {
      btnDrafts.title = withShortcut(
        '草稿列表：保存当前为草稿、恢复或删除草稿',
        'drafts.open'
      );
    }
    if (btnSearch) btnSearch.title = withShortcut('搜索节点', 'search.open');
    if (btnZoomIn) btnZoomIn.title = withShortcut('放大', 'zoom.in');
    if (btnZoomOut) btnZoomOut.title = withShortcut('缩小', 'zoom.out');
    if (btnPrint) btnPrint.title = withShortcut('生成打印视图', 'print.open');
    if (btnHelp) btnHelp.title = withShortcut('功能介绍与界面布局', 'help.open');
    syncUndoRedoTitles();
    syncZoomLabel();
  }

  function renderToolbar(): void {
    if (btnUndo) btnUndo.disabled = !lastInfo.canUndo;
    if (btnRedo) btnRedo.disabled = !lastInfo.canRedo;

    const view = store.viewState.view;
    if (btnVertical) {
      btnVertical.classList.toggle('is-active', view === 'vertical');
      btnVertical.setAttribute('aria-pressed', String(view === 'vertical'));
    }
    if (btnHorizontal) {
      btnHorizontal.classList.toggle('is-active', view === 'horizontal');
      btnHorizontal.setAttribute('aria-pressed', String(view === 'horizontal'));
    }

    if (selConnector) {
      selConnector.value = connectorStyle(store.viewState.connector);
    }

    const fileName = getFileName();
    if (projectNameEl) {
      projectNameEl.textContent = store.project.meta.title || '未命名项目';
      projectNameEl.title = fileName ? `当前文件：${fileName}` : '尚未保存到文件';
    }

    syncUndoRedoTitles();
    syncZoomLabel();
  }

  function renderStatus(): void {
    if (!statusEl) return;

    const project = store.project;
    const page = store.activePage();
    const axisCount = project.pages.reduce((sum, p) => sum + p.axes.length, 0);
    const missingCount = assets.missingIds(project).length;

    const parts: string[] = [
      `${project.pages.length} 页`,
      `${axisCount} 条时间轴`,
      `${store.nodeCount()} 个节点`,
      `本页 ${page.axes.length} 条轴`,
    ];

    if (missingCount > 0) {
      parts.push(`${missingCount} 个素材未关联`);
    }

    const savedAt = formatTime(store.lastSavedAt);
    if (lastInfo.dirty) {
      parts.push('已修改，尚未保存');
      if (savedAt) {
        parts.push(
          `${store.lastSavedKind === 'draft' ? '上次存为草稿于 ' : '上次保存于 '}${savedAt}`
        );
      }
    } else if (store.lastSavedKind === 'draft') {
      parts.push('已保存为草稿');
      if (savedAt) {
        parts.push(`草稿保存于 ${savedAt}`);
      }
    } else {
      parts.push('已保存');
      if (savedAt) {
        parts.push(`上次保存于 ${savedAt}`);
      }
    }

    const draftHint = getDraftSavedHint?.();
    if (draftHint) {
      parts.push(draftHint);
    }

    const fileName = getFileName();
    if (fileName) {
      parts.push(fileName);
    }

    statusEl.textContent = parts.join(' · ');
    statusEl.classList.toggle('is-dirty', Boolean(lastInfo.dirty));
  }

  function render(info?: StoreChangeInfo): void {
    if (info) {
      lastInfo = info;
    } else {
      lastInfo = {
        canUndo: store.canUndo(),
        canRedo: store.canRedo(),
        dirty: store.isDirty(),
        undoLabel: lastInfo.canUndo ? lastInfo.undoLabel : '',
        redoLabel: lastInfo.canRedo ? lastInfo.redoLabel : '',
      };
    }

    renderToolbar();
    renderStatus();
  }

  syncShortcutTitles();

  return { render, syncShortcutTitles };
}
