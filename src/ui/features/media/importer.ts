import {
  MAX_EMBED_BYTES,
  formatSize,
  hasOwn,
  mediaKindOfFile,
  uid,
  type AssetMode,
  type TimelineStore,
} from '../../../core/index.ts';
import { readLocalFile, type LocalFileData, type ProjectFsio } from '../../../platform/fsio.ts';
import { h } from '../../dom.ts';
import type { AssetRuntimeProvider, DialogApi, ToastApi } from '../../types.ts';

export type MediaAcceptKind = 'image' | 'av' | 'all';

export interface MediaImporterOptions {
  store: TimelineStore;
  assets: AssetRuntimeProvider;
  fsio: ProjectFsio;
  dialog: DialogApi;
  toast: ToastApi;
  onOpenZipFile: (file: File) => Promise<void>;
  onRefresh?: () => void;
}

export interface MediaAttachResult {
  added: number;
  oversized: number;
}

export interface MediaImporter {
  askMode(files: readonly File[]): Promise<AssetMode | null>;
  requestImportMedia(nodeId: string, acceptKind?: MediaAcceptKind): Promise<void>;
  importMediaFiles(nodeId: string, files: readonly File[]): Promise<string | void>;
  handleDrop(ev: DragEvent, targetNodeId?: string | null): Promise<void>;
  relinkFlow(targetAssetId?: string): Promise<void>;
  embedPathAssetsFlow(assetIds: readonly string[]): void;
  askEmbedBeforeSaveAs(): Promise<'embed' | 'keep' | null>;
  destroy(): void;
}

function isMediaFile(file: { name?: string; type?: string }): boolean {
  return mediaKindOfFile(file) !== 'other';
}

function resolveAcceptString(acceptKind?: MediaAcceptKind): string {
  if (acceptKind === 'image') return 'image/*';
  if (acceptKind === 'av') return 'video/*,audio/*';
  return 'image/*,video/*,audio/*';
}

function isExternalFileDrag(ev: DragEvent): boolean {
  const dt = ev.dataTransfer;
  if (!dt) return false;
  return Array.from(dt.types || []).includes('Files');
}

function pickLocalFiles(opts: { accept?: string; anyType?: boolean }): Promise<File[]> {
  return new Promise<File[]>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = opts.anyType ? '' : (opts.accept || 'image/*,video/*,audio/*');
    input.style.display = 'none';
    document.body.appendChild(input);

    let finished = false;
    const finish = (files: File[]) => {
      if (finished) return;
      finished = true;
      window.removeEventListener('focus', onFocus);
      if (input.parentNode) input.parentNode.removeChild(input);
      resolve(files);
    };

    const onFocus = () => {
      // 用户取消系统选择器时 change 不会触发，靠窗口重新获焦兜底
      setTimeout(() => {
        finish([]);
      }, 300);
    };

    input.addEventListener('cancel', () => {
      finish([]);
    });
    input.addEventListener('change', () => {
      finish(Array.from(input.files || []));
    });
    window.addEventListener('focus', onFocus);
    input.click();
  });
}

function formatImportMessage(result: MediaAttachResult): string {
  if (!result.added) return '';
  let message = `已导入 ${result.added} 个媒体文件`;
  if (result.oversized > 0) {
    message += `；其中 ${result.oversized} 个超过 ${formatSize(MAX_EMBED_BYTES)}，项目文件会很大`;
  }
  return message;
}

/**
 * 媒体导入、窗口全局文件拖放、重新关联缺失素材与另存为前路径素材打包询问。
 */
export function createMediaImporter(opts: MediaImporterOptions): MediaImporter {
  const { store, assets, fsio, dialog, toast, onOpenZipFile, onRefresh } = opts;

  /**
   * 弹出「嵌入项目 / 只存路径」二选一弹窗。
   * 初始两项均不选中，「导入」主按钮初始禁用，选定一项后才启用。
   */
  function askMode(files: readonly File[]): Promise<AssetMode | null> {
    if (files.length === 0) return Promise.resolve(null);
    const total = files.reduce((sum, f) => sum + (f.size || 0), 0);
    let picked: AssetMode | null = null;
    let confirmButton: HTMLButtonElement | null = null;
    const choiceButtons: HTMLButtonElement[] = [];

    const makeChoice = (mode: AssetMode): HTMLButtonElement => {
      const btn = h(
        'button',
        {
          class: 'choice',
          type: 'button',
          role: 'radio',
          'aria-checked': 'false',
          'data-mode': mode,
          'data-autofocus': mode === 'embed' ? '' : undefined,
          onclick: () => {
            picked = mode;
            for (const el of choiceButtons) {
              const active = el === btn;
              el.classList.toggle('is-picked', active);
              el.setAttribute('aria-checked', active ? 'true' : 'false');
            }
            if (confirmButton) {
              confirmButton.disabled = false;
            }
          },
        },
        [
          h('span', { class: 'choice-title' }, mode === 'embed' ? '嵌入项目' : '只存路径'),
          h(
            'span',
            { class: 'choice-desc' },
            mode === 'embed'
              ? '内容写进项目包。换电脑、移动文件夹都不会丢图，代价是项目文件变大。'
              : '项目里只记文件位置。项目文件很小，但素材被移动或换电脑后需要重新关联。'
          ),
        ]
      );
      choiceButtons.push(btn);
      return btn;
    };

    const title =
      files.length > 1
        ? `导入 ${files.length} 个文件`
        : `导入「${files[0]!.name}」`;

    return dialog
      .open<'go' | null>({
        title,
        content: [
          h(
            'p',
            { class: 'dialog-text' },
            `${files.length > 1 ? '共 ' : '大小 '}${formatSize(total)}。选择这些素材的保存方式：`
          ),
          h(
            'div',
            { class: 'choice-list', role: 'radiogroup', 'aria-label': '保存方式' },
            [makeChoice('embed'), makeChoice('path')]
          ),
        ],
        actions: [
          { label: '取消', value: null },
          // 不在 actions 配置里设 disabled: true，避免 dialog.ts 闭包锁死点击，改为 onOpen 禁用 DOM 按钮
          { label: '导入', value: 'go', primary: true },
        ],
        dismissValue: null,
        onOpen: (box) => {
          confirmButton = box.querySelector<HTMLButtonElement>('.btn-primary');
          if (confirmButton) {
            confirmButton.disabled = true;
          }
        },
        onAction: (val) => {
          if (val === 'go' && !picked) return false;
          return true;
        },
      })
      .then((res) => (res === 'go' ? picked : null));
  }

  function attachLoaded(
    nodeId: string,
    loaded: readonly LocalFileData[],
    mode: AssetMode
  ): MediaAttachResult {
    if (!store.findNode(nodeId)) {
      return { added: 0, oversized: 0 };
    }
    let added = 0;
    let oversized = 0;
    for (const item of loaded) {
      const id = uid('as');
      // 先缓存字节，再提交引用，保证重绘立即可见
      assets.adopt(id, item.bytes, item.type);
      const result = store.addAsset(
        {
          id,
          name: item.name,
          mime: item.type,
          mode,
          path: item.path,
          size: item.size,
        },
        nodeId
      );
      if (result.overSize && mode === 'embed') {
        oversized++;
      }
      added++;
    }
    return { added, oversized };
  }

  async function loadAllFiles(files: readonly File[]): Promise<LocalFileData[]> {
    const results = await Promise.all(
      files.map((file) => readLocalFile(file).catch(() => null))
    );
    return results.filter((item): item is LocalFileData => item !== null);
  }

  function reportAttach(result: MediaAttachResult): string {
    const message = formatImportMessage(result);
    if (!message) return '';
    toast.show(message, result.oversized > 0 ? { kind: 'warn' } : undefined);
    return message;
  }

  async function importAndReport(nodeId: string, mediaFiles: readonly File[]): Promise<void> {
    if (mediaFiles.length === 0 || !store.findNode(nodeId)) return;
    const mode = await askMode(mediaFiles);
    if (!mode) return;
    const loaded = await loadAllFiles(mediaFiles);
    if (loaded.length === 0) {
      toast.show('没有文件读取成功', { kind: 'error' });
      return;
    }
    reportAttach(attachLoaded(nodeId, loaded, mode));
  }

  /** 通过文件选择器导入媒体到指定节点 */
  async function requestImportMedia(nodeId: string, acceptKind?: MediaAcceptKind): Promise<void> {
    if (!store.findNode(nodeId)) return;
    const picked = await pickLocalFiles({ accept: resolveAcceptString(acceptKind) });
    const media = picked.filter(isMediaFile);
    if (media.length === 0) return;
    await importAndReport(nodeId, media);
  }

  /** 导入已获取的文件（例如粘贴板图片/文件），返回提示文案 */
  async function importMediaFiles(nodeId: string, files: readonly File[]): Promise<string | void> {
    if (!store.findNode(nodeId)) return '';
    const media = files.filter(isMediaFile);
    if (media.length === 0) return '';
    const mode = await askMode(media);
    if (!mode) return '';
    const loaded = await loadAllFiles(media);
    if (loaded.length === 0) {
      toast.show('没有文件读取成功', { kind: 'error' });
      return '没有文件读取成功';
    }
    return reportAttach(attachLoaded(nodeId, loaded, mode));
  }

  /** 处理外部文件拖放：单个 .zip 打开项目；媒体挂载到目标节点或当前选中节点 */
  async function handleDrop(ev: DragEvent, targetNodeId?: string | null): Promise<void> {
    const files = Array.from(ev.dataTransfer?.files || []);
    if (files.length === 0) return;

    const zip = files.find((f) => /\.zip$/i.test(f.name));
    if (zip && files.length === 1) {
      await onOpenZipFile(zip);
      return;
    }

    const media = files.filter(isMediaFile);
    if (media.length === 0) {
      toast.show('只支持图片、视频、音频；拖入 .zip 可以打开项目', { kind: 'warn' });
      return;
    }

    const nodeId = targetNodeId || store.selection.nodeId;
    if (!nodeId || !store.findNode(nodeId)) {
      toast.show('请先把文件拖到某个节点上，或先选中一个节点', { kind: 'warn' });
      return;
    }
    store.select(nodeId);
    await importAndReport(nodeId, media);
  }

  /** 重新关联缺失素材（按完整路径或文件名匹配） */
  async function relinkFlow(targetAssetId?: string): Promise<void> {
    const pending = assets.missingIds(store.project);
    if (pending.length === 0) {
      toast.show('没有需要关联的素材');
      return;
    }
    if (targetAssetId && assets.has(targetAssetId)) {
      toast.show('该素材已关联');
      return;
    }
    const files = await pickLocalFiles({ anyType: true });
    if (files.length === 0) return;
    const result = await fsio.relink(files);
    if (result.matched > 0) {
      toast.show(
        `已关联 ${result.matched} 个素材${result.stillMissing ? `，还有 ${result.stillMissing} 个没找到` : ''}`
      );
      onRefresh?.();
    } else {
      toast.show('没有匹配上任何缺失的素材（按文件名或原路径匹配）', { kind: 'warn' });
    }
  }

  /** 将已加载字节的「只存路径」素材转为嵌入项目 */
  function embedPathAssetsFlow(assetIds: readonly string[]): void {
    const valid = assetIds.filter((id) => {
      if (!hasOwn(store.project.assets, id)) return false;
      const asset = store.project.assets[id];
      return Boolean(asset && asset.mode === 'path' && assets.has(id));
    });
    if (valid.length === 0) {
      toast.show('没有可嵌入的素材（请先重新关联缺失素材）', { kind: 'warn' });
      return;
    }
    const count = store.embedPathAssets(valid);
    if (count > 0) {
      toast.show(`已把 ${count} 个素材改为嵌入项目`);
    }
  }

  /** 另存为前询问是否将当前会话已加载字节的「只存路径」素材一并收进新项目包 */
  async function askEmbedBeforeSaveAs(): Promise<'embed' | 'keep' | null> {
    const linkedPath = Object.keys(store.project.assets).filter((id) => {
      if (!hasOwn(store.project.assets, id)) return false;
      const asset = store.project.assets[id];
      return Boolean(asset && asset.mode === 'path' && assets.has(id));
    });
    if (linkedPath.length === 0) return 'keep';

    const choice = await dialog.open<'embed' | 'keep' | null>({
      title: '另存为',
      content: h(
        'p',
        { class: 'dialog-text' },
        `有 ${linkedPath.length} 个素材是「只存路径」。要把它们一并收进这个新文件吗？收进后新文件不依赖素材原位置，但体积会变大。`
      ),
      actions: [
        { label: '取消', value: null },
        { label: '保持路径', value: 'keep' },
        { label: '收进文件', value: 'embed', primary: true },
      ],
      dismissValue: null,
    });

    if (choice === 'embed') {
      store.embedPathAssets(linkedPath);
    }
    return choice;
  }

  function onWindowDragOver(ev: DragEvent): void {
    if (!isExternalFileDrag(ev)) return;
    ev.preventDefault();
    if (ev.dataTransfer) {
      ev.dataTransfer.dropEffect = 'copy';
    }
  }

  function onWindowDrop(ev: DragEvent): void {
    if (!isExternalFileDrag(ev)) return;
    const files = ev.dataTransfer?.files;
    if (!files || files.length === 0) return;
    ev.preventDefault();
    const targetNodeEl =
      ev.target instanceof Element ? ev.target.closest<HTMLElement>('.node[data-node-id]') : null;
    const targetNodeId = targetNodeEl?.dataset.nodeId ?? null;
    void handleDrop(ev, targetNodeId);
  }

  window.addEventListener('dragover', onWindowDragOver);
  window.addEventListener('drop', onWindowDrop);

  function destroy(): void {
    window.removeEventListener('dragover', onWindowDragOver);
    window.removeEventListener('drop', onWindowDrop);
  }

  return {
    askMode,
    requestImportMedia,
    importMediaFiles,
    handleDrop,
    relinkFlow,
    embedPathAssetsFlow,
    askEmbedBeforeSaveAs,
    destroy,
  };
}
