import type { LinkRef, TimelineStore } from '../../core/index.ts';
import type { ContextMenuApi, MenuItem, PasteLocationTarget, ToastApi } from '../types.ts';

export interface ContextMenusDeps {
  store: TimelineStore;
  menu: ContextMenuApi;
  toast: ToastApi;
  addAfter(nodeId: string): void;
  addBefore(nodeId: string): void;
  addChild(nodeId: string): void;
  copyNodes(ids?: string[]): void;
  cutNodes(ids?: string[]): void;
  duplicateNodes(ids?: string[]): void;
  pasteAt(target?: PasteLocationTarget): void;
  deleteNodes(ids: string[]): void;
  deleteAxis(axisId: string): void;
  deletePage(pageId: string): void;
  requestImportMedia(nodeId: string, acceptKind?: 'image' | 'av' | 'all'): void;
  renameAxis(axisId: string): void;
  renamePage(pageId: string): void;
}

export interface ContextMenusApi {
  readonly linkClipboard: LinkRef | null;
  copyNodeLink(nodeId: string): void;
  pasteNodeLink(targetNodeId: string): void;
  openNodeContextMenu(ev: MouseEvent, nodeId: string): void;
  openAxisContextMenu(ev: MouseEvent, axisId: string): void;
  openPageTabContextMenu(ev: MouseEvent, pageId: string): void;
  openCanvasContextMenu(ev: MouseEvent): void;
}

/**
 * 节点链接内存剪贴板与四类右键菜单（节点 / 时间轴 / 页面标签 / 画布空白）。
 */
export function createContextMenus(deps: ContextMenusDeps): ContextMenusApi {
  const { store, menu, toast } = deps;
  let linkClipboard: LinkRef | null = null;

  function copyNodeLink(nodeId: string): void {
    const node = store.findNode(nodeId);
    if (!node) return;
    linkClipboard = {
      type: 'node',
      target: nodeId,
      label: node.title || '未命名节点',
    };
    toast.show('已复制节点链接，在另一个节点上右键选「粘贴节点链接」');
  }

  function pasteNodeLink(targetNodeId: string): void {
    if (!linkClipboard) {
      toast.show('还没有复制节点链接');
      return;
    }
    if (linkClipboard.target === targetNodeId) {
      toast.show('不能链接到节点自己', { kind: 'warn' });
      return;
    }
    if (!store.addLink(targetNodeId, linkClipboard)) {
      toast.show('这个节点已经有指向它的链接了', { kind: 'warn' });
      return;
    }
    toast.show(`已添加指向「${linkClipboard.label}」的链接`);
  }

  function openNodeContextMenu(ev: MouseEvent, nodeId: string): void {
    const node = store.findNode(nodeId);
    if (!node) return;
    let ids = store.selectedIds();
    if (!ids.includes(nodeId)) {
      ids = [nodeId];
    }
    const many = ids.length > 1;
    const hasKids = node.children.length > 0;
    const collapsed = store.isCollapsed(nodeId);

    const items: MenuItem[] = [
      {
        label: many ? '在后面新增节点' : '在后面新增同级节点',
        hint: '回车',
        onClick: () => deps.addAfter(nodeId),
      },
      {
        label: '在前面插入同级节点',
        onClick: () => deps.addBefore(nodeId),
      },
      {
        label: '新增子节点',
        hint: 'Tab',
        onClick: () => deps.addChild(nodeId),
      },
      { separator: true },
      {
        label: many ? `复制 ${ids.length} 个节点` : '复制',
        hint: 'Ctrl+C',
        onClick: () => deps.copyNodes(ids),
      },
      {
        label: many ? `剪切 ${ids.length} 个节点` : '剪切',
        hint: 'Ctrl+X',
        onClick: () => deps.cutNodes(ids),
      },
      {
        label: many ? `原地复制 ${ids.length} 个节点` : '原地复制',
        hint: 'Ctrl+D',
        onClick: () => deps.duplicateNodes(ids),
      },
      {
        label: '复制节点链接',
        onClick: () => copyNodeLink(nodeId),
      },
      {
        label: '粘贴节点链接',
        disabled: !linkClipboard,
        onClick: () => pasteNodeLink(nodeId),
      },
      { separator: true },
      {
        label: '添加图片…',
        onClick: () => deps.requestImportMedia(nodeId, 'image'),
      },
      {
        label: '添加视频 / 音频…',
        onClick: () => deps.requestImportMedia(nodeId, 'av'),
      },
      { separator: true },
      {
        label: collapsed ? '展开' : '折叠',
        disabled: !hasKids,
        onClick: () => {
          store.toggleCollapse(nodeId);
        },
      },
      { separator: true },
      {
        label: '在后面粘贴',
        hint: 'Ctrl+V',
        disabled: !store.clipboard,
        onClick: () => deps.pasteAt({ nodeId }),
      },
      { separator: true },
      {
        label: many ? `删除 ${ids.length} 个节点` : '删除',
        hint: 'Delete',
        danger: true,
        onClick: () => deps.deleteNodes(ids),
      },
    ];

    menu.open(ev.clientX, ev.clientY, items);
  }

  function openAxisContextMenu(ev: MouseEvent, axisId: string): void {
    const found = store.findAxis(axisId);
    if (!found) return;

    const items: MenuItem[] = [
      {
        label: '在末尾新增节点',
        onClick: () => {
          store.addNodeToAxis(axisId);
        },
      },
      {
        label: '在末尾粘贴',
        hint: 'Ctrl+V',
        disabled: !store.clipboard,
        onClick: () => deps.pasteAt({ axisId }),
      },
      { separator: true },
      {
        label: '重命名',
        onClick: () => deps.renameAxis(axisId),
      },
      { separator: true },
      {
        label: '删除时间轴',
        danger: true,
        disabled: found.page.axes.length <= 1,
        onClick: () => deps.deleteAxis(axisId),
      },
    ];

    menu.open(ev.clientX, ev.clientY, items);
  }

  function openPageTabContextMenu(ev: MouseEvent, pageId: string): void {
    const page = store.findPage(pageId);
    if (!page) return;
    const onlyOnePage = store.project.pages.length <= 1;

    const items: MenuItem[] = [
      {
        label: '重命名页面',
        onClick: () => deps.renamePage(pageId),
      },
      {
        label: '新增页面',
        onClick: () => {
          store.addPage();
        },
      },
      { separator: true },
      {
        label: '删除页面',
        danger: true,
        disabled: onlyOnePage,
        onClick: () => deps.deletePage(pageId),
      },
    ];

    menu.open(ev.clientX, ev.clientY, items);
  }

  function openCanvasContextMenu(ev: MouseEvent): void {
    const page = store.activePage();
    const firstAxisId = page.axes[0]?.id;

    const items: MenuItem[] = [
      {
        label: '新增时间轴',
        onClick: () => {
          store.addAxis(page.id);
        },
      },
      {
        label: '新增页面',
        onClick: () => {
          store.addPage();
        },
      },
      { separator: true },
      {
        label: '全部选中',
        hint: 'Ctrl+A',
        onClick: () => {
          store.selectAll();
        },
      },
      {
        label: '在主时间轴末尾粘贴',
        hint: 'Ctrl+V',
        disabled: !store.clipboard || !firstAxisId,
        onClick: () => {
          if (firstAxisId) deps.pasteAt({ axisId: firstAxisId });
        },
      },
    ];

    menu.open(ev.clientX, ev.clientY, items);
  }

  return {
    get linkClipboard(): LinkRef | null {
      return linkClipboard;
    },
    copyNodeLink,
    pasteNodeLink,
    openNodeContextMenu,
    openAxisContextMenu,
    openPageTabContextMenu,
    openCanvasContextMenu,
  };
}
