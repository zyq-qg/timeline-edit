import {
  CONFIRM_DELETE_OVER,
  UNDO_TOAST_MS,
  connectorStyle,
  createStore,
  defaultShortcutBindings,
  encodeNodeClipMarker,
  type LinkRef,
  type ShortcutBindings,
  type StoreChangeInfo,
  type TimelineStore,
} from '../../core/index.ts';
import { createCanvasView, type CanvasViewApi } from '../canvas/index.ts';
import { createFocusKeeper, createPropertyPanel, type FocusKeeper, type PropertyPanel } from '../panel/index.ts';
import {
  createContextMenu,
  createDialog,
  createPageTabs,
  createSearchModal,
  createToast,
  createTopbarAndStatus,
  type PageTabsApi,
  type SearchModalApi,
  type TopbarStatusApi,
} from '../shell/index.ts';
import type {
  AssetRuntimeProvider,
  ContextMenuApi,
  DialogApi,
  PasteLocationTarget,
  ToastApi,
  UiActionHooks,
} from '../types.ts';
import { createAssetRuntime } from './asset-runtime.ts';
import { createContextMenus, type ContextMenusApi } from './context-menus.ts';
import { attachKeyboardAndPaste, type KeyboardPasteApi } from './keyboard-paste.ts';
import { attachNavigationBus, followLink, gotoAxis, gotoNode } from './navigation.ts';

/** 第 4 阶段可插拔特性接口 */
export interface AppFeatures {
  openProject(): Promise<unknown> | void;
  saveProject(): Promise<unknown> | void;
  saveProjectAs(): Promise<unknown> | void;
  openDrafts(): Promise<unknown> | void;
  openMarkdown(): Promise<unknown> | void;
  openPrintPreview(): Promise<unknown> | void;
  openSettings(): Promise<unknown> | void;
  openHelp(): Promise<unknown> | void;
  importMediaFiles(nodeId: string, files: File[]): Promise<string | void> | string | void;
  requestImportMedia(nodeId: string, acceptKind?: 'image' | 'av' | 'all'): void;
  relinkMissingAssets(assetId?: string): void;
  embedPathAssetsFlow(assetIds: string[]): void;
  openMediaPreview(assetId: string, nodeId?: string): void;
  getFileName(): string;
  getDraftSavedHint(): string;
  getShortcuts(): ShortcutBindings;
  isOverlayOpen(): boolean;
  isPrintOpen(): boolean;
  closePrint(): void;
  printNow(): void;
  onProjectReset(): Promise<unknown> | void;
  onBeforeUnloadFlush(): void;
}

export interface AppActions {
  refresh(): void;
  undo(): void;
  redo(): void;
  newProject(): Promise<void>;
  open(): void;
  save(): void;
  saveAs(): void;
  openDrafts(): void;
  openMarkdown(): void;
  openPrint(): void;
  openSettings(): void;
  openHelp(): void;
  addAfter(nodeId: string): void;
  addBefore(nodeId: string): void;
  addChild(nodeId: string): void;
  remove(ids?: string[]): void;
  deleteAxis(axisId: string): void;
  deletePage(pageId: string): void;
  moveSelected(delta: -1 | 1): boolean;
  navigate(key: 'ArrowUp' | 'ArrowDown' | 'Home' | 'End'): boolean;
  copy(ids?: string[]): void;
  cut(ids?: string[]): void;
  duplicate(ids?: string[]): void;
  paste(target?: PasteLocationTarget): void;
  copyNodeLink(nodeId: string): void;
  pasteNodeLink(nodeId: string): void;
  readonly linkClipboard: LinkRef | null;
  gotoNode(nodeId: string, opts?: { from?: string | null }): boolean;
  gotoAxis(axisId: string): boolean;
  followLink(link: LinkRef, fromNodeId?: string): void;
  focusAxisTitle(axisId: string): void;
  confirmDiscard(what: string): Promise<boolean>;
}

export interface AppController {
  readonly store: TimelineStore;
  readonly assets: AssetRuntimeProvider;
  readonly toast: ToastApi;
  readonly dialog: DialogApi;
  readonly menu: ContextMenuApi;
  readonly tabs: PageTabsApi;
  readonly topbarStatus: TopbarStatusApi;
  readonly searchModal: SearchModalApi;
  readonly canvasView: CanvasViewApi;
  readonly focusKeeper: FocusKeeper;
  readonly panel: PropertyPanel;
  readonly actions: AppActions;
  registerFeatures(partial: Partial<AppFeatures>): void;
  destroy(): void;
}

function defaultShortcutsProvider(): ShortcutBindings {
  return defaultShortcutBindings();
}

function bindClick(id: string, handler: () => void): (() => void) {
  const el = document.getElementById(id);
  if (!el) return () => {};
  el.addEventListener('click', handler);
  return () => {
    el.removeEventListener('click', handler);
  };
}

/**
 * 装配整个应用外壳、画布、属性面板、渲染流水线、分级删除确认、
 * 右键菜单、导航总线、快捷键、全局 paste 与第 4 阶段可插拔特性槽。
 */
export function createAppController(): AppController {
  const canvasEl = document.getElementById('canvas');
  const panelEl = document.getElementById('panel');
  const tabsEl = document.getElementById('page-tabs');
  const toastEl = document.getElementById('toast');
  const printPreviewEl = document.getElementById('print-preview');

  if (!canvasEl || !panelEl || !tabsEl || !toastEl) {
    throw new Error('缺少必需的界面容器元素（#canvas / #panel / #page-tabs / #toast）');
  }

  const store = createStore();
  const assets = createAssetRuntime();
  const toast = createToast(toastEl);
  const dialog = createDialog();
  const menu = createContextMenu();

  const features: Partial<AppFeatures> = {};

  const getShortcuts = (): ShortcutBindings =>
    features.getShortcuts ? features.getShortcuts() : defaultShortcutsProvider();
  const getFileName = (): string =>
    features.getFileName ? features.getFileName() : '';
  const getDraftSavedHint = (): string =>
    features.getDraftSavedHint ? features.getDraftSavedHint() : '';
  const isPrintOpen = (): boolean => {
    if (features.isPrintOpen) return features.isPrintOpen();
    return Boolean(printPreviewEl && !printPreviewEl.hidden);
  };
  const closePrint = (): void => {
    if (features.closePrint) {
      features.closePrint();
      return;
    }
    if (printPreviewEl) {
      printPreviewEl.hidden = true;
      document.body.classList.remove('is-printing');
    }
  };
  const printNow = (): void => {
    if (features.printNow) {
      features.printNow();
      return;
    }
    window.print();
  };

  function showPendingFeature(label: string): void {
    toast.show(`「${label}」将在第 4 阶段接入`, { kind: 'info' });
  }

  let lastInfo: StoreChangeInfo = {
    label: '',
    origin: 'init',
    nodeId: null,
    field: null,
    transient: true,
    canUndo: store.canUndo(),
    canRedo: store.canRedo(),
    dirty: store.isDirty(),
    undoLabel: '',
    redoLabel: '',
  };

  let canvasView!: CanvasViewApi;
  let tabs!: PageTabsApi;
  let topbarStatus!: TopbarStatusApi;
  let searchModal!: SearchModalApi;
  let focusKeeper!: FocusKeeper;
  let panel!: PropertyPanel;
  let contextMenus!: ContextMenusApi;
  let keyboardPaste!: KeyboardPasteApi;

  function focusPanelTitle(): void {
    const input =
      panelEl!.querySelector<HTMLInputElement>('[data-field="title"]') ??
      panelEl!.querySelector<HTMLInputElement>('.field .input');
    if (input) {
      input.focus();
      input.select();
    }
  }

  function writeNodeClipMarker(ids: readonly string[]): void {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(encodeNodeClipMarker(ids)).catch(() => {
        // file:// 或无剪贴板权限时忽略，内存剪贴板仍正常可用
      });
    }
  }

  function doUndo(): void {
    const label = store.undo();
    if (label) toast.show(`已撤销「${label}」`);
  }

  function doRedo(): void {
    const label = store.redo();
    if (label) toast.show(`已重做「${label}」`);
  }

  function countSubtreeNodes(ids: readonly string[]): number {
    const seen = new Set<string>();
    for (const id of ids) {
      for (const sid of store.subtreeIds(id)) {
        seen.add(sid);
      }
    }
    return seen.size;
  }

  function countPageNodes(pageId: string): number {
    const page = store.findPage(pageId);
    if (!page) return 0;
    const roots: string[] = [];
    for (const axis of page.axes) {
      roots.push(...axis.nodes);
    }
    roots.push(...page.unfiled);
    return countSubtreeNodes(roots);
  }

  function performDeleteNodes(tops: readonly string[], count: number): void {
    const removed = store.deleteNodes(tops);
    if (removed <= 0) return;
    toast.show(`已删除 ${count} 个节点`, {
      duration: UNDO_TOAST_MS,
      action: { label: '撤销', onClick: doUndo },
    });
  }

  function deleteNodesWithConfirm(ids?: string[]): void {
    const targetIds = ids && ids.length > 0 ? ids : store.selectedIds();
    const tops = store.topmost(targetIds);
    if (tops.length === 0) return;
    const count = countSubtreeNodes(tops);

    if (count > CONFIRM_DELETE_OVER) {
      void dialog
        .confirm({
          title: `删除 ${count} 个节点`,
          message: `要删除 ${count} 个节点吗？按 Ctrl+Z 可以撤销。`,
          okLabel: '删除',
          danger: true,
        })
        .then((ok) => {
          if (ok) performDeleteNodes(tops, count);
        });
      return;
    }
    performDeleteNodes(tops, count);
  }

  function deleteAxisWithConfirm(axisId: string): void {
    const found = store.findAxis(axisId);
    if (!found) return;
    if (found.page.axes.length <= 1) {
      toast.show('每一页至少保留一条时间轴', { kind: 'warn' });
      return;
    }
    const count = countSubtreeNodes(found.axis.nodes);
    const title = found.axis.title || '未命名时间轴';
    const message = count
      ? `删除时间轴「${title}」及其 ${count} 个节点？按 Ctrl+Z 可以撤销。`
      : `删除时间轴「${title}」？按 Ctrl+Z 可以撤销。`;

    void dialog
      .confirm({
        title: '删除时间轴',
        message,
        okLabel: '删除',
        danger: true,
      })
      .then((ok) => {
        if (!ok) return;
        if (store.deleteAxis(axisId)) {
          toast.show(`已删除时间轴「${title}」`, {
            duration: UNDO_TOAST_MS,
            action: { label: '撤销', onClick: doUndo },
          });
        }
      });
  }

  function deletePageWithConfirm(pageId: string): void {
    const page = store.findPage(pageId);
    if (!page || store.project.pages.length <= 1) return;
    const count = countPageNodes(pageId);
    const title = page.title || '未命名页面';
    const message = count
      ? `删除页面「${title}」及其 ${count} 个节点？按 Ctrl+Z 可以撤销。`
      : `删除页面「${title}」？按 Ctrl+Z 可以撤销。`;

    void dialog
      .confirm({
        title: '删除页面',
        message,
        okLabel: '删除',
        danger: true,
      })
      .then((ok) => {
        if (!ok) return;
        if (store.deletePage(pageId)) {
          toast.show(`已删除页面「${title}」`, {
            duration: UNDO_TOAST_MS,
            action: { label: '撤销', onClick: doUndo },
          });
        }
      });
  }

  function confirmDiscard(what: string): Promise<boolean> {
    if (!store.isDirty()) return Promise.resolve(true);
    return dialog.confirm({
      title: '放弃未保存的修改？',
      message: `当前项目有尚未保存的修改，${what}会丢失这些修改。`,
      okLabel: '放弃修改',
      cancelLabel: '返回',
      danger: true,
    });
  }

  async function newProject(): Promise<void> {
    const ok = await confirmDiscard('新建项目');
    if (!ok) return;
    assets.clear();
    store.reset();
    await features.onProjectReset?.();
    toast.show('已新建空白项目');
  }

  function copyNodesAction(ids?: string[]): void {
    const targets = ids && ids.length > 0 ? ids : store.selectedIds();
    if (targets.length === 0) {
      toast.show('先选中要复制的节点');
      return;
    }
    const tops = store.copyNodes(targets);
    if (tops.length === 0) return;
    writeNodeClipMarker(tops);
    toast.show(`已复制 ${tops.length} 个节点`);
  }

  function cutNodesAction(ids?: string[]): void {
    const targets = ids && ids.length > 0 ? ids : store.selectedIds();
    if (targets.length === 0) {
      toast.show('先选中要剪切的节点');
      return;
    }
    const tops = store.cutNodes(targets);
    if (tops.length === 0) return;
    toast.show(`已剪切 ${tops.length} 个节点，按 Ctrl+Z 可撤销`);
  }

  function duplicateNodesAction(ids?: string[]): void {
    const targets = ids && ids.length > 0 ? ids : store.selectedIds();
    if (targets.length === 0) {
      toast.show('先选中要复制的节点');
      return;
    }
    const made = store.duplicateNodes(targets);
    if (made.length === 0) return;
    toast.show(`已原地复制 ${made.length} 个节点`);
  }

  function pasteAtAction(target?: PasteLocationTarget): void {
    if (!store.clipboard) {
      toast.show('剪贴板是空的');
      return;
    }
    const result = store.paste(target);
    if (!result) {
      toast.show('没有可以粘贴的位置', { kind: 'warn' });
      return;
    }
    let message = `已粘贴 ${result.roots.length} 个节点`;
    if (result.missingAssets.length > 0) {
      message += `；其中 ${result.missingAssets.length} 个素材的记录一并带入`;
    }
    toast.show(message);
  }

  function addAfter(nodeId: string): void {
    const id = store.addSibling(nodeId);
    if (id) focusPanelTitle();
  }

  function addBefore(nodeId: string): void {
    const id = store.addSiblingBefore(nodeId);
    if (id) focusPanelTitle();
  }

  function addChild(nodeId: string): void {
    const id = store.addChild(nodeId);
    if (id) focusPanelTitle();
  }

  function focusAxisTitle(axisId: string): void {
    store.select(null, axisId);
    const input =
      panelEl!.querySelector<HTMLInputElement>('[data-field="axis-title"]') ??
      panelEl!.querySelector<HTMLInputElement>('.field .input');
    if (input) {
      input.focus();
      input.select();
    }
  }

  // 右键菜单与链接剪贴板
  contextMenus = createContextMenus({
    store,
    menu,
    toast,
    addAfter,
    addBefore,
    addChild,
    copyNodes: copyNodesAction,
    cutNodes: cutNodesAction,
    duplicateNodes: duplicateNodesAction,
    pasteAt: pasteAtAction,
    deleteNodes: deleteNodesWithConfirm,
    deleteAxis: deleteAxisWithConfirm,
    deletePage: deletePageWithConfirm,
    requestImportMedia: (nodeId, acceptKind) => {
      if (features.requestImportMedia) {
        features.requestImportMedia(nodeId, acceptKind);
      } else {
        showPendingFeature('导入媒体素材');
      }
    },
    renameAxis: (axisId) => canvasView.rename.startAxisRename(axisId),
    renamePage: (pageId) => tabs.startRename(pageId),
  });

  // UI 统一动作钩子
  const hooks: UiActionHooks = {
    onDeleteNodes: deleteNodesWithConfirm,
    onDeleteAxis: deleteAxisWithConfirm,
    onDeletePage: deletePageWithConfirm,
    onFollowLink: (link, fromNodeId) =>
      followLink(store, dialog, toast, canvasView, link, fromNodeId),
    onOpenMediaPreview: (assetId, nodeId) => {
      if (features.openMediaPreview) {
        features.openMediaPreview(assetId, nodeId);
      } else {
        showPendingFeature('媒体预览');
      }
    },
    onRequestImportMedia: (nodeId, acceptKind) => {
      if (features.requestImportMedia) {
        features.requestImportMedia(nodeId, acceptKind);
      } else {
        showPendingFeature('导入媒体素材');
      }
    },
    onRequestRelinkAssets: (assetId) => {
      if (features.relinkMissingAssets) {
        features.relinkMissingAssets(assetId);
      } else {
        showPendingFeature('重新关联缺失素材');
      }
    },
    onRequestEmbedPathAssets: (assetIds) => {
      if (features.embedPathAssetsFlow) {
        features.embedPathAssetsFlow(assetIds);
      } else {
        showPendingFeature('嵌入路径素材');
      }
    },
    onOpenNodeContextMenu: (ev, nodeId) => contextMenus.openNodeContextMenu(ev, nodeId),
    onOpenAxisContextMenu: (ev, axisId) => contextMenus.openAxisContextMenu(ev, axisId),
    onOpenPageTabContextMenu: (ev, pageId) => contextMenus.openPageTabContextMenu(ev, pageId),
    onOpenCanvasContextMenu: (ev) => contextMenus.openCanvasContextMenu(ev),
    onCopyNodes: copyNodesAction,
    onCutNodes: cutNodesAction,
    onDuplicateNodes: duplicateNodesAction,
    onPasteAt: pasteAtAction,
    onRenameAxis: (axisId) => canvasView.rename.startAxisRename(axisId),
    onRenamePage: (pageId) => tabs.startRename(pageId),
    getFileName,
  };

  // 初始化外壳、画布与属性面板
  tabs = createPageTabs(tabsEl, store, hooks);
  topbarStatus = createTopbarAndStatus({
    store,
    assets,
    getFileName,
    getDraftSavedHint,
    getShortcuts,
    getZoomPercent: () => Math.round(canvasView ? canvasView.zoom.get() * 100 : 100),
  });
  searchModal = createSearchModal(store, (nodeId) => {
    gotoNode(store, canvasView, nodeId);
  });
  canvasView = createCanvasView({
    canvasEl,
    panelEl,
    store,
    assets,
    hooks,
    onZoomChange: () => {
      topbarStatus.render(lastInfo);
    },
  });
  focusKeeper = createFocusKeeper(panelEl, canvasEl, store);
  panel = createPropertyPanel({
    panelEl,
    store,
    assets,
    hooks,
    onFieldEdited: () => {
      focusKeeper.syncTypingHint();
    },
  });

  // 导航事件总线
  const detachNavBus = attachNavigationBus(canvasEl, canvasView);

  // 核心渲染流水线
  function render(info?: StoreChangeInfo): void {
    const nextInfo = info ?? lastInfo;
    // 先提交进行中的就地改名；若产生新提交则本次旧渲染跳过
    const committedCanvas = canvasView.rename.commitActive();
    const committedTab = tabs.commitRename();
    if (committedCanvas || committedTab) return;

    lastInfo = nextInfo;

    if (nextInfo.origin === 'panel' && nextInfo.nodeId && nextInfo.field !== 'color') {
      const patched = canvasView.patchNode(nextInfo.nodeId);
      if (!patched) {
        canvasView.renderFull();
      }
      topbarStatus.render(nextInfo);
      focusKeeper.syncTypingHint();
      return;
    }

    if (nextInfo.origin === 'select') {
      canvasView.syncSelectionClasses();
      topbarStatus.render(nextInfo);
      const snap = focusKeeper.capture();
      panel.render();
      focusKeeper.restore(snap);
      focusKeeper.syncTypingHint();
      return;
    }

    canvasView.renderFull();
    tabs.render();
    topbarStatus.render(nextInfo);

    if (nextInfo.origin !== 'panel') {
      const snap = focusKeeper.capture();
      panel.render();
      focusKeeper.restore(snap);
    }

    focusKeeper.syncTypingHint();
  }

  // 键盘与全局粘贴分流
  keyboardPaste = attachKeyboardAndPaste({
    canvasEl,
    store,
    canvasView,
    dialog,
    toast,
    menu,
    searchModal,
    getShortcuts,
    isOverlayOpen: () => Boolean(features.isOverlayOpen?.()),
    isPrintOpen,
    closePrint,
    printNow,
    onAction: {
      newProject: () => void newProject(),
      openProject: () => {
        if (features.openProject) void features.openProject();
        else showPendingFeature('打开项目');
      },
      saveProject: () => {
        if (features.saveProject) void features.saveProject();
        else showPendingFeature('保存项目');
      },
      saveProjectAs: () => {
        if (features.saveProjectAs) void features.saveProjectAs();
        else showPendingFeature('另存为');
      },
      openDrafts: () => {
        if (features.openDrafts) void features.openDrafts();
        else showPendingFeature('草稿列表');
      },
      openPrint: () => {
        if (features.openPrintPreview) void features.openPrintPreview();
        else showPendingFeature('打印视图');
      },
      openHelp: () => {
        if (features.openHelp) void features.openHelp();
        else showPendingFeature('帮助');
      },
      undo: doUndo,
      redo: doRedo,
      copy: () => copyNodesAction(),
      cut: () => cutNodesAction(),
      duplicate: () => duplicateNodesAction(),
      addAfter,
      addChild,
      removeSelected: () => deleteNodesWithConfirm(),
      importMediaFiles: (nodeId, files) =>
        features.importMediaFiles ? features.importMediaFiles(nodeId, files) : undefined,
      hasMediaImporter: () => Boolean(features.importMediaFiles),
    },
  });

  // 顶栏按钮接线
  const unbinders: Array<() => void> = [
    bindClick('btn-new', () => void newProject()),
    bindClick('btn-open', () => {
      if (features.openProject) void features.openProject();
      else showPendingFeature('打开项目');
    }),
    bindClick('btn-save', () => {
      if (features.saveProject) void features.saveProject();
      else showPendingFeature('保存项目');
    }),
    bindClick('btn-save-as', () => {
      if (features.saveProjectAs) void features.saveProjectAs();
      else showPendingFeature('另存为');
    }),
    bindClick('btn-drafts', () => {
      if (features.openDrafts) void features.openDrafts();
      else showPendingFeature('草稿列表');
    }),
    bindClick('btn-markdown', () => {
      if (features.openMarkdown) void features.openMarkdown();
      else showPendingFeature('Markdown 导入/导出');
    }),
    bindClick('btn-undo', doUndo),
    bindClick('btn-redo', doRedo),
    bindClick('btn-search', () => searchModal.toggle()),
    bindClick('btn-vertical', () => {
      store.setView('vertical');
    }),
    bindClick('btn-horizontal', () => {
      store.setView('horizontal');
    }),
    bindClick('btn-zoom-out', () => {
      canvasView.zoom.zoomOut();
    }),
    bindClick('btn-zoom-reset', () => {
      canvasView.zoom.reset();
    }),
    bindClick('btn-zoom-in', () => {
      canvasView.zoom.zoomIn();
    }),
    bindClick('btn-zoom-fit', () => {
      canvasView.zoom.fit();
    }),
    bindClick('btn-help', () => {
      if (features.openHelp) void features.openHelp();
      else showPendingFeature('帮助');
    }),
    bindClick('btn-settings', () => {
      if (features.openSettings) void features.openSettings();
      else showPendingFeature('设置');
    }),
    bindClick('btn-print', () => {
      if (features.openPrintPreview) void features.openPrintPreview();
      else showPendingFeature('打印视图');
    }),
  ];

  // 连接线样式下拉
  const selConnector = document.getElementById('sel-connector') as HTMLSelectElement | null;
  if (selConnector) {
    const onConnectorChange = (): void => {
      store.setConnector(connectorStyle(selConnector.value));
    };
    selConnector.addEventListener('change', onConnectorChange);
    unbinders.push(() => selConnector.removeEventListener('change', onConnectorChange));
  }

  // 面板单行输入框按回车：失焦以便继续用单键新增节点
  const onPanelKeyDown = (ev: KeyboardEvent): void => {
    if (
      ev.key !== 'Enter' ||
      ev.isComposing ||
      ev.defaultPrevented ||
      !(ev.target instanceof HTMLInputElement)
    ) {
      return;
    }
    ev.preventDefault();
    ev.target.blur();
  };
  panelEl.addEventListener('keydown', onPanelKeyDown);

  // 未保存离开页面提醒
  const onBeforeUnload = (ev: BeforeUnloadEvent): void => {
    features.onBeforeUnloadFlush?.();
    if (!store.isDirty()) return;
    ev.preventDefault();
    ev.returnValue = '';
  };
  window.addEventListener('beforeunload', onBeforeUnload);

  // 订阅 store 并做首次渲染
  const unsubscribeStore = store.subscribe(render);
  topbarStatus.syncShortcutTitles();
  render(lastInfo);

  const actions: AppActions = {
    refresh: () => {
      const canUndo = store.canUndo();
      const canRedo = store.canRedo();
      render({
        ...lastInfo,
        origin: 'io',
        nodeId: null,
        field: null,
        canUndo,
        canRedo,
        dirty: store.isDirty(),
        undoLabel: canUndo ? lastInfo.undoLabel : '',
        redoLabel: canRedo ? lastInfo.redoLabel : '',
      });
    },
    undo: doUndo,
    redo: doRedo,
    newProject,
    open: () => {
      if (features.openProject) void features.openProject();
      else showPendingFeature('打开项目');
    },
    save: () => {
      if (features.saveProject) void features.saveProject();
      else showPendingFeature('保存项目');
    },
    saveAs: () => {
      if (features.saveProjectAs) void features.saveProjectAs();
      else showPendingFeature('另存为');
    },
    openDrafts: () => {
      if (features.openDrafts) void features.openDrafts();
      else showPendingFeature('草稿列表');
    },
    openMarkdown: () => {
      if (features.openMarkdown) void features.openMarkdown();
      else showPendingFeature('Markdown 导入/导出');
    },
    openPrint: () => {
      if (features.openPrintPreview) void features.openPrintPreview();
      else showPendingFeature('打印视图');
    },
    openSettings: () => {
      if (features.openSettings) void features.openSettings();
      else showPendingFeature('设置');
    },
    openHelp: () => {
      if (features.openHelp) void features.openHelp();
      else showPendingFeature('帮助');
    },
    addAfter,
    addBefore,
    addChild,
    remove: deleteNodesWithConfirm,
    deleteAxis: deleteAxisWithConfirm,
    deletePage: deletePageWithConfirm,
    moveSelected: (delta) => keyboardPaste.moveSelectedByKeyboard(delta),
    navigate: (key) => keyboardPaste.navigateCanvas(key),
    copy: copyNodesAction,
    cut: cutNodesAction,
    duplicate: duplicateNodesAction,
    paste: pasteAtAction,
    copyNodeLink: (nodeId) => contextMenus.copyNodeLink(nodeId),
    pasteNodeLink: (nodeId) => contextMenus.pasteNodeLink(nodeId),
    get linkClipboard(): LinkRef | null {
      return contextMenus.linkClipboard;
    },
    gotoNode: (nodeId, opts) => gotoNode(store, canvasView, nodeId, opts),
    gotoAxis: (axisId) => gotoAxis(store, canvasView, axisId),
    followLink: (link, fromNodeId) =>
      followLink(store, dialog, toast, canvasView, link, fromNodeId),
    focusAxisTitle,
    confirmDiscard,
  };

  function registerFeatures(partial: Partial<AppFeatures>): void {
    Object.assign(features, partial);
    topbarStatus.syncShortcutTitles();
    topbarStatus.render(lastInfo);
  }

  function destroy(): void {
    unsubscribeStore();
    window.removeEventListener('beforeunload', onBeforeUnload);
    panelEl!.removeEventListener('keydown', onPanelKeyDown);
    for (const off of unbinders) off();
    keyboardPaste.destroy();
    detachNavBus();
    focusKeeper.destroy();
    canvasView.destroy();
    searchModal.close();
    menu.close();
    dialog.closeAll();
    toast.hide();
    assets.clear();
  }

  return {
    store,
    assets,
    toast,
    dialog,
    menu,
    tabs,
    topbarStatus,
    searchModal,
    canvasView,
    focusKeeper,
    panel,
    actions,
    registerFeatures,
    destroy,
  };
}
