import { hasOwn, mediaKind, type MediaKind, type TimelineStore } from '../../../core/index.ts';
import { h } from '../../dom.ts';
import type { AssetRuntimeProvider, ToastApi } from '../../types.ts';

export interface MediaPlayerOptions {
  store: TimelineStore;
  assets: AssetRuntimeProvider;
  toast: ToastApi;
}

export interface MediaPlayer {
  open(assetId: string, nodeId?: string): void;
  close(): void;
  readonly isOpen: boolean;
  destroy(): void;
}

const KIND_LABEL: Readonly<Record<Exclude<MediaKind, 'other'>, string>> = {
  image: '图片',
  video: '视频',
  audio: '音频',
};

const MIN_SCALE = 1;
const MAX_SCALE = 8;

function clampScale(value: number): number {
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(value * 100) / 100));
}

/**
 * 媒体预览器：
 * - 图片灯箱：100%~800% 滚轮锚点缩放、按钮/+/- 缩放、拖拽平移、双击切换 100%/200%、←/→ 循环切换同节点图片；
 * - 视频/音频弹窗：原生 controls 播放，关闭时立即 pause() 并清空 src。
 */
export function createMediaPlayer(opts: MediaPlayerOptions): MediaPlayer {
  const { store, assets, toast } = opts;

  let overlay: HTMLElement | null = null;
  let dragCleanup: (() => void) | null = null;

  let activeNodeId: string | null = null;
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let list: string[] = [];
  let index = 0;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let imgEl: HTMLImageElement | null = null;
  let labelEl: HTMLElement | null = null;

  function findCaption(nodeId: string | null, assetId: string): string {
    if (!nodeId) return '';
    const node = store.findNode(nodeId);
    if (!node) return '';
    const ref = node.media.find((m) => m.asset === assetId);
    return ref?.caption || '';
  }

  function buildImageHint(caption: string): string {
    const extra = list.length > 1 ? ` · ← → 切换（${index + 1} / ${list.length}）` : '';
    return `${caption ? `${caption} · ` : ''}滚轮缩放 · 放大后可拖动 · 双击切换 1:1${extra} · 按 Esc 关闭`;
  }

  function applyTransform(): void {
    if (!imgEl) return;
    imgEl.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    imgEl.style.cursor = scale > 1 ? (dragging ? 'grabbing' : 'grab') : 'zoom-in';
    if (labelEl) {
      labelEl.textContent = `${Math.round(scale * 100)}%`;
    }
  }

  function resetView(): void {
    scale = 1;
    tx = 0;
    ty = 0;
    applyTransform();
  }

  function zoomBy(delta: number, origin?: { x: number; y: number }): void {
    if (!imgEl) return;
    const next = clampScale(scale + delta);
    if (next === scale) return;

    if (origin && scale > 0) {
      // 以指针位置为锚点：缩放前后指针下对应的像素位置保持不动
      const ratio = next / scale;
      tx = origin.x - (origin.x - tx) * ratio;
      ty = origin.y - (origin.y - ty) * ratio;
    }
    scale = next;
    if (scale === 1) {
      tx = 0;
      ty = 0;
    }
    applyTransform();
  }

  function showImage(assetId: string): void {
    const asset = hasOwn(store.project.assets, assetId) ? store.project.assets[assetId] : undefined;
    const url = assets.urlOf(assetId);
    if (!asset || !url) {
      toast.show('这张图片在当前会话里没有内容', { kind: 'warn' });
      return;
    }
    const caption = findCaption(activeNodeId, assetId);
    scale = 1;
    tx = 0;
    ty = 0;
    if (imgEl) {
      imgEl.src = url;
      imgEl.alt = caption || asset.name;
      applyTransform();
    }
    const titleEl = overlay?.querySelector<HTMLElement>('.dialog-player .dialog-title');
    if (titleEl) {
      titleEl.textContent = asset.name;
      titleEl.title = asset.name;
    }
    const openLink = overlay?.querySelector<HTMLAnchorElement>('.player-head-actions a.btn');
    if (openLink) {
      openLink.href = url;
    }
    const hintEl = overlay?.querySelector<HTMLElement>('.dialog-hint');
    if (hintEl) {
      hintEl.textContent = buildImageHint(caption);
    }
  }

  function step(delta: number): void {
    if (list.length < 2) {
      toast.show('这个节点只有一张图片');
      return;
    }
    index = (index + delta + list.length) % list.length;
    const nextId = list[index];
    if (nextId) showImage(nextId);
  }

  function close(): void {
    if (!overlay) return;
    // 先暂停并清空 src，否则关闭后音视频仍会继续播放
    const mediaEls = overlay.querySelectorAll<HTMLMediaElement>('video, audio');
    for (const el of mediaEls) {
      try {
        el.pause();
      } catch {
        // 忽略未就绪媒体暂停错误
      }
      el.removeAttribute('src');
    }
    if (overlay.parentNode) {
      overlay.parentNode.removeChild(overlay);
    }
    overlay = null;
    document.removeEventListener('keydown', onKeyDown, true);
    if (dragCleanup) {
      dragCleanup();
      dragCleanup = null;
    }
    imgEl = null;
    labelEl = null;
    dragging = false;
    activeNodeId = null;
  }

  function onKeyDown(ev: KeyboardEvent): void {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      return;
    }
    if (!imgEl) return;
    if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      step(-1);
      return;
    }
    if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      step(1);
      return;
    }
    if (ev.key === '0') {
      ev.preventDefault();
      resetView();
      return;
    }
    if (ev.key === '+' || ev.key === '=') {
      ev.preventDefault();
      zoomBy(0.25);
      return;
    }
    if (ev.key === '-') {
      ev.preventDefault();
      zoomBy(-0.25);
    }
  }

  function open(assetId: string, nodeId?: string): void {
    const asset = hasOwn(store.project.assets, assetId) ? store.project.assets[assetId] : undefined;
    const url = assets.urlOf(assetId);
    if (!asset || !url) {
      toast.show('这个素材在当前会话里没有内容，无法预览', { kind: 'warn' });
      return;
    }

    const kind = mediaKind(asset.mime);
    if (kind !== 'image' && kind !== 'video' && kind !== 'audio') {
      toast.show('只支持预览图片、视频和音频', { kind: 'warn' });
      return;
    }

    close();

    const isImage = kind === 'image';
    const actions: HTMLElement[] = [];
    let bodyContent: HTMLElement | Array<HTMLElement | null>;
    let hintText: string;

    if (isImage) {
      activeNodeId = nodeId ?? store.selection.nodeId;
      const node = activeNodeId ? store.findNode(activeNodeId) : null;
      list = [];
      if (node) {
        for (const ref of node.media) {
          const item = hasOwn(store.project.assets, ref.asset)
            ? store.project.assets[ref.asset]
            : undefined;
          if (item && mediaKind(item.mime) === 'image' && assets.urlOf(ref.asset)) {
            list.push(ref.asset);
          }
        }
      }
      if (!list.includes(assetId)) {
        list = [assetId];
      }
      index = list.indexOf(assetId);
      scale = 1;
      tx = 0;
      ty = 0;

      const caption = findCaption(activeNodeId, assetId);
      const imageNode = h('img', {
        class: 'lightbox-image',
        src: url,
        alt: caption || asset.name,
        draggable: false,
        style: {
          '-webkit-user-drag': 'none',
          'user-select': 'none',
        },
        onwheel: (ev: WheelEvent) => {
          ev.preventDefault();
          if (!imgEl) return;
          const delta = ev.deltaY > 0 ? -0.1 : 0.1;
          const rect = imgEl.getBoundingClientRect();
          zoomBy(delta, {
            x: ev.clientX - (rect.left + rect.width / 2),
            y: ev.clientY - (rect.top + rect.height / 2),
          });
        },
        onmousedown: (ev: MouseEvent) => {
          if (ev.button !== 0) return;
          ev.preventDefault();
          if (scale <= 1) return;
          dragging = true;
          startX = ev.clientX - tx;
          startY = ev.clientY - ty;
          if (imgEl) imgEl.style.cursor = 'grabbing';
        },
        ondragstart: (ev: DragEvent) => {
          ev.preventDefault();
        },
        ondblclick: (ev: MouseEvent) => {
          ev.preventDefault();
          if (scale === 1) zoomBy(1);
          else resetView();
        },
      });
      imageNode.draggable = false;
      imgEl = imageNode;
      bodyContent = imageNode;

      actions.push(
        h(
          'a',
          {
            class: 'btn btn-small',
            href: url,
            target: '_blank',
            rel: 'noopener',
            title: '在新标签页打开这张图片',
          },
          '在新标签页打开'
        ),
        h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            title: '缩小（-）',
            onclick: () => zoomBy(-0.25),
          },
          '－'
        ),
        h('span', { class: 'player-zoom-label' }, '100%'),
        h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            title: '放大（+）',
            onclick: () => zoomBy(0.25),
          },
          '＋'
        ),
        h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            title: '回到适应窗口（0）',
            onclick: resetView,
          },
          '适应'
        )
      );

      hintText = buildImageHint(caption);
    } else {
      bodyContent = [
        kind === 'audio'
          ? h('span', { class: 'player-audio-icon', 'aria-hidden': 'true' }, '♪')
          : null,
        h(kind, {
          class: 'player-media',
          src: url,
          controls: true,
          autoplay: true,
          preload: 'metadata',
        }),
      ];
      hintText = '按 Esc 或点空白处关闭；播放进度不会保存。';
    }

    actions.push(
      h(
        'button',
        {
          class: 'btn btn-small',
          type: 'button',
          onclick: close,
        },
        '关闭'
      )
    );

    const container = h(
      'div',
      {
        class: 'overlay',
        onmousedown: (ev: MouseEvent) => {
          if (ev.target === overlay) close();
        },
      },
      h(
        'div',
        {
          class: `dialog dialog-player is-${kind}${isImage ? ' dialog-lightbox' : ''}`,
          role: 'dialog',
          'aria-modal': 'true',
        },
        [
          h('div', { class: 'player-head' }, [
            h('div', { class: 'player-head-main' }, [
              h('span', { class: 'player-kind' }, KIND_LABEL[kind]),
              h('h2', { class: 'dialog-title', title: asset.name }, asset.name),
            ]),
            h('div', { class: 'player-head-actions' }, actions),
          ]),
          bodyContent,
          h('p', { class: 'dialog-hint' }, hintText),
        ]
      )
    );

    overlay = container;
    document.body.appendChild(container);
    document.addEventListener('keydown', onKeyDown, true);

    if (isImage) {
      dragging = false;
      labelEl = container.querySelector<HTMLElement>('.player-zoom-label');
      const onMouseMove = (ev: MouseEvent) => {
        if (!dragging) return;
        tx = ev.clientX - startX;
        ty = ev.clientY - startY;
        applyTransform();
      };
      const onMouseUp = () => {
        if (!dragging) return;
        dragging = false;
        if (imgEl) imgEl.style.cursor = scale > 1 ? 'grab' : 'zoom-in';
      };
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
      dragCleanup = () => {
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
      };
      applyTransform();
    } else {
      const media = container.querySelector<HTMLMediaElement>('.player-media');
      if (media && typeof media.play === 'function') {
        const playPromise = media.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {
            // 无用户手势时允许浏览器拒绝自动播放，交由控件手动播放
          });
        }
      }
    }
  }

  return {
    open,
    close,
    get isOpen(): boolean {
      return Boolean(overlay);
    },
    destroy: close,
  };
}
