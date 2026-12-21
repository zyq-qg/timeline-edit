import {
  describeLink,
  hasOwn,
  mediaKind,
  shade,
  tint,
  type LinkRef,
  type MediaKind,
  type MediaRef,
  type TimelineStore,
} from '../../core/index.ts';
import { h } from '../dom.ts';
import type { AssetRuntimeProvider, UiActionHooks } from '../types.ts';
import type { InlineRenameApi } from './rename.ts';

const KIND_ICON: Record<MediaKind, string> = {
  image: '▢',
  video: '▶',
  audio: '♪',
  other: '?',
};

const KIND_LABEL: Record<MediaKind, string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  other: '素材',
};

const LINK_ICON: Record<LinkRef['type'], string> = {
  web: '🌐',
  node: '↦',
  axis: '⎇',
  file: '📄',
};

export interface NodeCardContext {
  store: TimelineStore;
  assets: AssetRuntimeProvider;
  hooks: Pick<UiActionHooks, 'onFollowLink' | 'onOpenMediaPreview' | 'onOpenNodeContextMenu'>;
  rename: InlineRenameApi;
  nodeElMap: Map<string, HTMLLIElement>;
  onScheduleConnectors: () => void;
}

/** 分支根（顶层节点）用饱和色，子孙用同色系浅色 */
export function nodeColors(color: string, depth: number): Record<string, string> {
  return {
    '--branch': color,
    '--card-bg': depth === 0 ? color : tint(color, 0.62),
    '--card-fg': shade(color, 0.7),
  };
}

/** 找出 li.node 的直属 .node-card 子元素 */
export function directCardOf(li: Element | null | undefined): HTMLElement | null {
  if (!li) return null;
  for (let i = 0; i < li.children.length; i++) {
    const child = li.children[i];
    if (child instanceof HTMLElement && child.classList.contains('node-card')) {
      return child;
    }
  }
  return null;
}

/**
 * 判断点击目标是否落在卡片内的交互区或正文区。
 * 正文允许双击选词，不进入改名；按钮 / 链接 / 媒体 / 标签 / 输入控件各自有独立交互。
 */
function isInteractiveInsideCard(target: EventTarget | null, card: HTMLElement): boolean {
  let el: Node | null = target instanceof Node ? target : null;
  while (el && el !== card) {
    if (el instanceof Element) {
      const tag = el.tagName;
      if (
        tag === 'BUTTON' ||
        tag === 'A' ||
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT'
      ) {
        return true;
      }
      if (
        el.classList.contains('thumb') ||
        el.classList.contains('chip') ||
        el.classList.contains('node-body') ||
        el.classList.contains('rename-input')
      ) {
        return true;
      }
    }
    el = el.parentNode;
  }
  return false;
}

function renderMedia(ctx: NodeCardContext, ref: MediaRef, nodeId: string): HTMLElement {
  const assetsMap = ctx.store.content.assets;
  const asset = hasOwn(assetsMap, ref.asset) ? assetsMap[ref.asset] : undefined;
  const url = ctx.assets.urlOf(ref.asset);
  const kind: MediaKind = asset ? mediaKind(asset.mime) : 'other';
  const box = h('figure', { class: `thumb thumb-${kind}` });

  if (url && kind === 'image') {
    box.appendChild(
      h(
        'a',
        {
          class: 'thumb-zoom',
          href: url,
          target: '_blank',
          rel: 'noopener',
          draggable: false,
          title: '点击放大查看；Ctrl+点击或中键点开新标签页',
          onclick: (event: MouseEvent) => {
            event.stopPropagation();
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
            event.preventDefault();
            ctx.hooks.onOpenMediaPreview(ref.asset, nodeId);
          },
          onauxclick: (event: MouseEvent) => {
            event.stopPropagation();
          },
        },
        h('img', {
          src: url,
          alt: ref.caption || asset?.name || '',
          draggable: false,
        })
      )
    );
  } else if (url && (kind === 'video' || kind === 'audio')) {
    const assetName = asset?.name || '';
    box.appendChild(
      h(
        'button',
        {
          class: 'thumb-play',
          type: 'button',
          draggable: false,
          title: `播放预览：${assetName}`,
          onclick: (event: MouseEvent) => {
            event.stopPropagation();
            ctx.hooks.onOpenMediaPreview(ref.asset, nodeId);
          },
        },
        [
          h('span', { class: 'thumb-play-main' }, [
            h('span', { class: 'thumb-play-icon' }, KIND_ICON[kind]),
            h('span', { class: 'thumb-play-kind' }, KIND_LABEL[kind]),
            kind === 'audio'
              ? h('span', { class: 'thumb-wave', 'aria-hidden': 'true' }, [
                  h('i'),
                  h('i'),
                  h('i'),
                  h('i'),
                  h('i'),
                  h('i'),
                ])
              : null,
          ]),
          h('span', { class: 'thumb-play-name' }, assetName),
        ]
      )
    );
  } else {
    const isPlayable = kind === 'video' || kind === 'audio';
    const fullName = asset ? asset.name : '素材已不存在';
    const statusText = isPlayable ? `${KIND_LABEL[kind]} · 未关联` : '未关联';
    box.appendChild(
      h(
        'div',
        {
          class: 'thumb-missing',
          title: asset ? `${KIND_LABEL[kind]}「${fullName}」需要重新关联` : fullName,
        },
        [
          h('span', { class: 'thumb-missing-icon' }, KIND_ICON[kind]),
          h('span', { class: 'thumb-missing-text' }, statusText),
          asset ? h('span', { class: 'thumb-missing-name' }, fullName) : null,
        ]
      )
    );
  }

  if (ref.caption) {
    box.appendChild(h('figcaption', null, ref.caption));
  }
  return box;
}

function renderLinkChip(ctx: NodeCardContext, nodeId: string, link: LinkRef): HTMLElement {
  const icon = LINK_ICON[link.type] ?? '🔗';
  const text = link.label || describeLink(ctx.store.content, link);
  return h(
    'button',
    {
      class: 'chip chip-link',
      type: 'button',
      draggable: false,
      title: text,
      onclick: (event: MouseEvent) => {
        event.stopPropagation();
        ctx.hooks.onFollowLink(link, nodeId);
      },
    },
    [h('span', { class: 'chip-icon' }, icon), h('span', { class: 'chip-text' }, text)]
  );
}

function quickAddButton(
  kind: 'before' | 'after' | 'child',
  label: string,
  action: () => void
): HTMLElement {
  return h(
    'button',
    {
      class: `node-add node-add-${kind}`,
      type: 'button',
      draggable: false,
      title: label,
      'aria-label': label,
      onmousedown: (event: MouseEvent) => {
        event.preventDefault();
      },
      onclick: (event: MouseEvent) => {
        event.stopPropagation();
        action();
      },
    },
    '＋'
  );
}

/**
 * 构建单个节点的 `.node-card`（不含子树）。
 * 抽离出来以支持单节点 O(1) 原地替换（patchNodeCard）。
 */
export function buildNodeCard(
  ctx: NodeCardContext,
  nodeId: string,
  depth: number,
  inUnfiled = false
): HTMLElement | null {
  const { store } = ctx;
  const node = store.findNode(nodeId);
  if (!node) return null;

  const selection = store.selection;
  const selected = selection.nodeIds.includes(nodeId);
  const primary = selection.nodeId === nodeId;
  const hasChildren = node.children.length > 0;
  const collapsed = store.isCollapsed(nodeId);

  const label = (node.title || '未命名节点') + (node.time ? `，${node.time}` : '');

  const card = h(
    'div',
    {
      class: `node-card${selected ? ' is-selected' : ''}${primary ? ' is-primary' : ''}`,
      draggable: true,
      dataset: {
        nodeId,
        collapsed: collapsed ? 'true' : 'false',
      },
      tabindex: primary ? 0 : -1,
      role: 'treeitem',
      'aria-label': label,
      'aria-selected': selected ? 'true' : 'false',
      'aria-expanded': hasChildren ? (collapsed ? 'false' : 'true') : undefined,
      onmousedown: (event: MouseEvent) => {
        const currentCard = event.currentTarget as HTMLElement;
        // 双击第二下阻止选中文字：标题即将替换为输入框
        if (event.detail >= 2 && !isInteractiveInsideCard(event.target, currentCard)) {
          event.preventDefault();
        }
      },
      onclick: (event: MouseEvent) => {
        event.stopPropagation();
        const currentCard = event.currentTarget as HTMLElement;
        if (event.detail >= 2 && !isInteractiveInsideCard(event.target, currentCard)) {
          if (currentCard.querySelector('.rename-input')) return;
          if (!store.selection.nodeIds.includes(nodeId) || store.selection.nodeIds.length !== 1) {
            store.select(nodeId);
          }
          ctx.rename.startNodeRename(nodeId);
          return;
        }
        store.select(nodeId, null, {
          additive: event.ctrlKey || event.metaKey,
          range: event.shiftKey,
        });
      },
      oncontextmenu: (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        if (!store.selection.nodeIds.includes(nodeId)) {
          store.select(nodeId);
        }
        ctx.hooks.onOpenNodeContextMenu(event, nodeId);
      },
    },
    [
      depth === 0 ? h('span', { class: 'node-anchor' }) : null,
      h(
        'div',
        {
          class: `node-title${node.title ? '' : ' is-empty'}`,
          title: '双击改名',
          ondblclick: (event: MouseEvent) => {
            event.stopPropagation();
            if (card.querySelector('.rename-input')) return;
            ctx.rename.startNodeRename(nodeId);
          },
        },
        node.title || '未命名节点'
      ),
      node.time
        ? h(
            'div',
            { class: `node-time${depth === 0 && !inUnfiled ? ' node-time-outside' : ''}` },
            node.time
          )
        : null,
      node.body ? h('div', { class: 'node-body' }, node.body) : null,
      node.media.length > 0
        ? h(
            'div',
            { class: 'node-thumbs' },
            node.media.map((ref) => renderMedia(ctx, ref, nodeId))
          )
        : null,
      node.links.length > 0
        ? h(
            'div',
            { class: 'node-chips' },
            node.links.map((link) => renderLinkChip(ctx, nodeId, link))
          )
        : null,
      quickAddButton('before', '在前面插入同级节点', () => {
        store.addSiblingBefore(nodeId);
      }),
      quickAddButton('after', '在后面新增同级节点', () => {
        store.addSibling(nodeId);
      }),
      h('span', { class: 'node-edge' }, [
        hasChildren
          ? h(
              'button',
              {
                class: 'node-toggle',
                type: 'button',
                draggable: false,
                title: collapsed ? '展开' : '折叠',
                'aria-label': collapsed ? '展开子节点' : '折叠子节点',
                // 阻止抢走右侧面板输入框焦点
                onmousedown: (event: MouseEvent) => {
                  event.preventDefault();
                },
                onclick: (event: MouseEvent) => {
                  event.stopPropagation();
                  store.toggleCollapse(nodeId);
                },
              },
              collapsed ? String(node.children.length) : '−'
            )
          : null,
        quickAddButton('child', '新增子节点', () => {
          store.addChild(nodeId);
        }),
      ]),
    ]
  );

  return card;
}

/** 渲染单个节点 `li.node`（含其未折叠子树），并写入 `nodeElMap` 索引 */
export function renderNodeItem(
  ctx: NodeCardContext,
  nodeId: string,
  depth: number,
  inheritedColor: string,
  inUnfiled = false
): HTMLLIElement | null {
  const node = ctx.store.findNode(nodeId);
  if (!node) return null;

  const color = node.color || inheritedColor;
  const hasChildren = node.children.length > 0;
  const collapsed = ctx.store.isCollapsed(nodeId);
  const card = buildNodeCard(ctx, nodeId, depth, inUnfiled);
  if (!card) return null;

  const item = h(
    'li',
    {
      class:
        'node' +
        (depth === 0 ? ' node-root' : '') +
        (hasChildren ? ' has-children' : '') +
        (collapsed ? ' is-collapsed' : ''),
      dataset: {
        nodeId,
        ownColor: node.color || '',
      },
      style: nodeColors(color, depth),
    },
    card
  );

  ctx.nodeElMap.set(nodeId, item);

  if (hasChildren && !collapsed) {
    const childrenList = h(
      'ol',
      { class: 'node-children' },
      node.children.map((cid) => renderNodeItem(ctx, cid, depth + 1, color, inUnfiled))
    );
    item.appendChild(childrenList);
  }

  return item;
}

function syncAxisHasRootTimes(ctx: NodeCardContext, axisEl: Element | null): void {
  if (!axisEl) return;
  const containerId =
    axisEl.getAttribute('data-container-id') || axisEl.getAttribute('data-axis-id');
  if (!containerId) return;
  const ids = ctx.store.containerList(containerId);
  if (!ids) return;
  const hasRootTimes = ids.some((nid) => Boolean(ctx.store.findNode(nid)?.time));
  axisEl.classList.toggle('has-root-times', hasRootTimes);
}

/**
 * O(1) 原地替换单节点 `.node-card`，保留子树 DOM 不动。
 * 若节点不在画布上（跨页/已折叠）或节点自身覆盖色发生变化（需要向子树继承），
 * 返回 false 交由调用方退回全量重绘。
 */
export function patchNodeCard(ctx: NodeCardContext, nodeId: string): boolean {
  const item = ctx.nodeElMap.get(nodeId);
  if (!item || !item.isConnected) return false;

  const node = ctx.store.findNode(nodeId);
  if (!node) return false;

  // 若节点覆盖色发生改变，交回全量重绘以正确更新子树继承色
  if ((item.dataset.ownColor ?? '') !== (node.color || '')) {
    return false;
  }

  const oldCard = directCardOf(item);
  if (!oldCard) return false;

  const depth = item.classList.contains('node-root') ? 0 : 1;
  const axisEl = item.closest('.axis');
  const inUnfiled = Boolean(axisEl?.classList.contains('axis-unfiled'));

  const hadFocus = document.activeElement === oldCard;
  const newCard = buildNodeCard(ctx, nodeId, depth, inUnfiled);
  if (!newCard) return false;

  item.replaceChild(newCard, oldCard);
  if (hadFocus) {
    newCard.focus({ preventScroll: true });
  }

  if (depth === 0) {
    syncAxisHasRootTimes(ctx, axisEl);
  }
  ctx.onScheduleConnectors();
  return true;
}
