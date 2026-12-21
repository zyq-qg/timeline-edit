import {
  branchColor,
  describeLink,
  hasOwn,
  mediaKind,
  type Axis,
  type LinkRef,
  type MediaKind,
  type MediaRef,
  type TimelineStore,
  type TypographyRole,
  type TypographyRolesMap,
} from '../../../core/index.ts';
import { clear, h } from '../../dom.ts';
import type { AssetRuntimeProvider, DialogApi, ToastApi } from '../../types.ts';
import {
  downloadOutlinePng,
  resolveInheritedNodeColor,
  type ExportOutlinePngResult,
  type PrintScope,
} from './png-canvas.ts';

export interface CreatePrintFeatureOptions {
  store: TimelineStore;
  assets: AssetRuntimeProvider;
  dialog: DialogApi;
  toast: ToastApi;
  getTypography?: () => TypographyRolesMap;
  getFontFamilyForRole?: (role: TypographyRole) => string;
}

export interface PrintFeatureApi {
  readonly isOpen: boolean;
  readonly scope: PrintScope | null;
  askPrintScope(): Promise<PrintScope | null>;
  open(): Promise<void>;
  show(scope?: PrintScope): void;
  close(): void;
  printNow(): Promise<void>;
  exportPng(): Promise<ExportOutlinePngResult | null>;
  destroy(): void;
}

const KIND_LABEL: Readonly<Record<MediaKind, string>> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  other: '素材',
};

const KIND_ICON: Readonly<Record<MediaKind, string>> = {
  image: '▢',
  video: '▶',
  audio: '♪',
  other: '?',
};

const LINK_TYPE_LABEL: Readonly<Record<LinkRef['type'], string>> = {
  web: '网页',
  node: '节点',
  axis: '时间轴',
  file: '本地文件',
};

function renderMediaFigure(
  store: TimelineStore,
  assets: AssetRuntimeProvider,
  ref: MediaRef
): HTMLElement {
  const asset = hasOwn(store.project.assets, ref.asset)
    ? store.project.assets[ref.asset]
    : undefined;
  const url = assets.urlOf(ref.asset);
  const kind: MediaKind = asset ? mediaKind(asset.mime) : 'other';
  const figure = h('figure', { class: 'print-figure' });

  if (url && kind === 'image') {
    figure.appendChild(
      h('img', {
        src: url,
        alt: ref.caption || asset?.name || '',
        dataset: { assetId: ref.asset },
      })
    );
  } else if (kind === 'image') {
    figure.appendChild(
      h('div', { class: 'print-missing' }, `素材未关联：${asset?.name || ref.asset}`)
    );
  } else {
    const label = `${KIND_ICON[kind]} ${asset ? asset.name : '素材'}（${url ? KIND_LABEL[kind] : '未关联'}）`;
    figure.appendChild(h('div', { class: 'print-missing' }, label));
  }

  if (ref.caption) {
    figure.appendChild(h('figcaption', null, ref.caption));
  }
  return figure;
}

function renderOutlineNode(
  store: TimelineStore,
  assets: AssetRuntimeProvider,
  nodeId: string,
  inheritedColor: string,
  visited: Set<string>
): HTMLElement | null {
  if (visited.has(nodeId)) return null;
  const node = store.findNode(nodeId);
  if (!node) return null;
  visited.add(nodeId);

  const color = node.color || inheritedColor;

  const item = h(
    'li',
    {
      class: 'print-node',
      style: { '--branch': color },
    },
    [
      h('div', { class: 'print-node-head' }, [
        h('span', { class: 'print-dot' }),
        h('span', { class: 'print-node-title' }, node.title || '未命名节点'),
        node.time ? h('span', { class: 'print-node-time' }, node.time) : null,
      ]),
      node.body ? h('div', { class: 'print-node-body' }, node.body) : null,
      node.media.length > 0
        ? h(
            'div',
            { class: 'print-figures' },
            node.media.map((ref) => renderMediaFigure(store, assets, ref))
          )
        : null,
      node.links.length > 0
        ? h(
            'ul',
            { class: 'print-links' },
            node.links.map((link) =>
              h(
                'li',
                null,
                `${link.label || describeLink(store.content, link)}（${LINK_TYPE_LABEL[link.type]}）`
              )
            )
          )
        : null,
    ]
  );

  if (node.children.length > 0) {
    const childNodes = node.children
      .map((cid) => renderOutlineNode(store, assets, cid, color, visited))
      .filter((el): el is HTMLElement => el !== null);
    if (childNodes.length > 0) {
      item.appendChild(h('ol', { class: 'print-children' }, childNodes));
    }
  }

  return item;
}

function renderOutlineAxis(
  store: TimelineStore,
  assets: AssetRuntimeProvider,
  axis: Axis,
  visited: Set<string>
): HTMLElement {
  const nodes = axis.nodes
    .map((nid, idx) => renderOutlineNode(store, assets, nid, branchColor(idx), visited))
    .filter((el): el is HTMLElement => el !== null);

  return h('section', { class: 'print-axis' }, [
    h('h2', { class: 'print-axis-title' }, axis.title || '未命名时间轴'),
    nodes.length > 0
      ? h('ol', { class: 'print-nodes' }, nodes)
      : h('p', { class: 'print-empty' }, '（这条时间轴还没有节点）'),
  ]);
}

/**
 * 渲染真实 DOM 缩进大纲至打印容器（对齐 `print.css` 类名，不使用 innerHTML）。
 */
export function renderPrintOutline(
  container: HTMLElement,
  store: TimelineStore,
  assets: AssetRuntimeProvider,
  scope?: PrintScope
): void {
  const effectiveScope: PrintScope = scope ?? {
    mode: 'page',
    pageId: store.activePage().id,
  };
  const page = store.findPage(effectiveScope.pageId) ?? store.activePage();
  const visited = new Set<string>();

  clear(container);

  if (effectiveScope.mode === 'subtree') {
    container.appendChild(
      h('header', { class: 'print-header' }, [
        h('h1', { class: 'print-title' }, store.project.meta.title || '未命名项目'),
        h('div', { class: 'print-meta' }, page.title || '未命名页面'),
      ])
    );

    const rootNode = store.findNode(effectiveScope.nodeId);
    if (!rootNode) {
      container.appendChild(h('p', { class: 'print-empty' }, '（选中的节点已不存在）'));
      return;
    }

    const rootColor =
      rootNode.color || resolveInheritedNodeColor(store, effectiveScope.nodeId);
    const rendered = renderOutlineNode(store, assets, effectiveScope.nodeId, rootColor, visited);
    if (rendered) {
      container.appendChild(h('ol', { class: 'print-nodes print-root' }, rendered));
    }
    return;
  }

  const axes =
    effectiveScope.mode === 'axes'
      ? page.axes.filter((axis) => effectiveScope.axisIds.includes(axis.id))
      : page.axes;

  const metaText =
    effectiveScope.mode === 'axes'
      ? `${page.title || '未命名页面'} · 已选 ${axes.length} 条时间轴`
      : page.title || '未命名页面';

  container.appendChild(
    h('header', { class: 'print-header' }, [
      h('h1', { class: 'print-title' }, store.project.meta.title || '未命名项目'),
      h('div', { class: 'print-meta' }, metaText),
    ])
  );

  if (axes.length === 0) {
    container.appendChild(h('p', { class: 'print-empty' }, '（没有可打印的时间轴）'));
    return;
  }

  for (const axis of axes) {
    container.appendChild(renderOutlineAxis(store, assets, axis, visited));
  }
}

async function waitForFontsReady(): Promise<void> {
  try {
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      await document.fonts.ready;
    }
  } catch {
    // 忽略字体就绪异常
  }
}

/**
 * 创建打印大纲预览、范围选择弹窗与 PNG 导出控制器。
 */
export function createPrintFeature(opts: CreatePrintFeatureOptions): PrintFeatureApi {
  const { store, assets, dialog, toast, getTypography, getFontFamilyForRole } = opts;

  const printPreview = document.getElementById('print-preview');
  const printRoot = document.getElementById('print-root');
  const btnPrintBack = document.getElementById('btn-print-back') as HTMLButtonElement | null;
  const btnPrintPng = document.getElementById('btn-print-png') as HTMLButtonElement | null;
  const btnPrintGo = document.getElementById('btn-print-go') as HTMLButtonElement | null;

  let currentScope: PrintScope | null = null;
  let exportingPng = false;
  let destroyed = false;

  function isOpen(): boolean {
    return Boolean(printPreview && !printPreview.hidden);
  }

  async function askPrintScope(): Promise<PrintScope | null> {
    const page = store.activePage();
    const sel = store.selection;
    const singleNodeId =
      sel.nodeIds.length === 1 && sel.nodeId && store.findNode(sel.nodeId)
        ? sel.nodeId
        : null;
    const singleNode = singleNodeId ? store.findNode(singleNodeId) : null;

    type ScopeRadio = 'page' | 'axes' | 'node';
    const scopeState: { mode: ScopeRadio } = { mode: 'page' };
    const pickedAxes = new Map<string, boolean>();
    for (const axis of page.axes) {
      pickedAxes.set(axis.id, true);
    }

    let primaryBtn: HTMLButtonElement | null = null;

    const selectedAxisIds = (): string[] =>
      page.axes.filter((axis) => pickedAxes.get(axis.id) === true).map((axis) => axis.id);

    const syncPrimaryDisabled = (): void => {
      if (!primaryBtn) return;
      primaryBtn.disabled = scopeState.mode === 'axes' && selectedAxisIds().length === 0;
    };

    const makeRadio = (value: ScopeRadio, label: string, checked: boolean): HTMLElement =>
      h('label', { class: 'check' }, [
        h('input', {
          type: 'radio',
          name: 'print-scope',
          value,
          checked,
          onchange: () => {
            scopeState.mode = value;
            syncPrimaryDisabled();
          },
        }),
        h('span', null, label),
      ]);

    const axisCheckboxes = page.axes.map((axis) =>
      h('label', { class: 'check' }, [
        h('input', {
          type: 'checkbox',
          checked: true,
          onchange: (ev: Event) => {
            const target = ev.target as HTMLInputElement | null;
            pickedAxes.set(axis.id, Boolean(target?.checked));
            syncPrimaryDisabled();
          },
        }),
        h('span', null, `${axis.title || '未命名时间轴'}（${axis.nodes.length} 个顶层节点）`),
      ])
    );

    const nodeRadio = singleNode
      ? makeRadio(
          'node',
          `只导出选中的节点「${singleNode.title || '未命名节点'}」及其子节点`,
          false
        )
      : null;

    const result = await dialog.open<'go' | null>({
      title: '打印视图',
      wide: true,
      content: [
        h('p', { class: 'dialog-text' }, '选择要排进打印视图的内容：'),
        h('div', { class: 'choice-list' }, [
          makeRadio('page', `当前页面「${page.title || '未命名页面'}」的全部时间轴`, true),
          makeRadio('axes', '只导出勾选的时间轴', false),
          nodeRadio,
        ]),
        h(
          'div',
          { class: 'check-list' },
          axisCheckboxes.length > 0
            ? axisCheckboxes
            : h('p', { class: 'dialog-text' }, '当前页面还没有时间轴')
        ),
      ],
      actions: [
        { label: '取消', value: null },
        { label: '生成打印视图', value: 'go', primary: true },
      ],
      dismissValue: null,
      onOpen: (box) => {
        primaryBtn = box.querySelector<HTMLButtonElement>('.btn-primary');
        syncPrimaryDisabled();
      },
      onAction: (val) => {
        if (val === 'go' && scopeState.mode === 'axes' && selectedAxisIds().length === 0) {
          toast.show('至少要勾选一条时间轴', { kind: 'warn' });
          return false;
        }
        return true;
      },
    });

    if (result !== 'go') return null;

    if (scopeState.mode === 'node' && singleNodeId) {
      return { mode: 'subtree', pageId: page.id, nodeId: singleNodeId };
    }
    if (scopeState.mode === 'axes') {
      const ids = selectedAxisIds();
      if (ids.length === 0) {
        toast.show('至少要勾选一条时间轴', { kind: 'warn' });
        return null;
      }
      return { mode: 'axes', pageId: page.id, axisIds: ids };
    }
    return { mode: 'page', pageId: page.id };
  }

  function show(scope?: PrintScope): void {
    if (destroyed) return;
    currentScope = scope ?? { mode: 'page', pageId: store.activePage().id };
    if (printRoot) {
      renderPrintOutline(printRoot, store, assets, currentScope);
    }
    if (printPreview) {
      printPreview.hidden = false;
    }
    document.body.classList.add('is-printing');
    btnPrintGo?.focus();
  }

  function close(): void {
    if (printPreview) {
      printPreview.hidden = true;
    }
    document.body.classList.remove('is-printing');
  }

  async function open(): Promise<void> {
    if (destroyed) return;
    const chosen = await askPrintScope();
    if (!chosen || destroyed) return;
    show(chosen);
  }

  async function printNow(): Promise<void> {
    if (!isOpen() && printRoot) {
      renderPrintOutline(printRoot, store, assets, {
        mode: 'page',
        pageId: store.activePage().id,
      });
    }
    await waitForFontsReady();
    window.print();
  }

  async function exportPng(): Promise<ExportOutlinePngResult | null> {
    if (!isOpen()) {
      toast.show('请先生成打印视图，再导出图片', { kind: 'warn' });
      return null;
    }
    if (exportingPng) return null;

    exportingPng = true;
    if (btnPrintPng) btnPrintPng.disabled = true;

    try {
      const effectiveScope: PrintScope = currentScope ?? {
        mode: 'page',
        pageId: store.activePage().id,
      };
      const result = await downloadOutlinePng({
        store,
        assets,
        scope: effectiveScope,
        getTypography,
        getFontFamilyForRole,
        scale: 2,
      });
      toast.show(`已导出 ${result.fileName}（${result.width}×${result.height}）`);
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '未知错误');
      toast.show(`导出 PNG 失败：${msg}`, { kind: 'error' });
      return null;
    } finally {
      exportingPng = false;
      if (btnPrintPng) btnPrintPng.disabled = false;
    }
  }

  const onBackClick = (): void => {
    close();
  };

  const onPrintClick = (): void => {
    void printNow();
  };

  const onPngClick = (): void => {
    void exportPng();
  };

  const onBeforePrint = (): void => {
    if (isOpen()) return;
    if (printRoot) {
      renderPrintOutline(printRoot, store, assets, {
        mode: 'page',
        pageId: store.activePage().id,
      });
    }
  };

  btnPrintBack?.addEventListener('click', onBackClick);
  btnPrintGo?.addEventListener('click', onPrintClick);
  btnPrintPng?.addEventListener('click', onPngClick);
  window.addEventListener('beforeprint', onBeforePrint);

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    btnPrintBack?.removeEventListener('click', onBackClick);
    btnPrintGo?.removeEventListener('click', onPrintClick);
    btnPrintPng?.removeEventListener('click', onPngClick);
    window.removeEventListener('beforeprint', onBeforePrint);
  }

  return {
    get isOpen(): boolean {
      return isOpen();
    },
    get scope(): PrintScope | null {
      return currentScope;
    },
    askPrintScope,
    open,
    show,
    close,
    printNow,
    exportPng,
    destroy,
  };
}
