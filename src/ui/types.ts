import type { LinkRef, Project } from '../core/index.ts';
import type { DomChild } from './dom.ts';

export type ToastKind = 'info' | 'warn' | 'error';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  kind?: ToastKind;
  duration?: number;
  action?: ToastAction;
}

export interface ToastApi {
  show(msg: string, opts?: ToastOptions): void;
  hide(): void;
}

export interface DialogAction<T = string | boolean | null> {
  label: string;
  value: T;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
}

export interface DialogOptions<T = string | boolean | null> {
  title: string;
  content: DomChild;
  actions: DialogAction<T>[];
  dismissValue?: T;
  className?: string;
  wide?: boolean;
  onOpen?: (box: HTMLElement, close: (val: T) => void) => void;
  onAction?: (val: T) => boolean | void | Promise<boolean | void>;
}

export interface ConfirmOptions {
  title?: string;
  message: DomChild;
  okLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface AlertOptions {
  title?: string;
  message: DomChild;
  okLabel?: string;
}

export interface DialogApi {
  open<T = string | boolean | null>(opts: DialogOptions<T>): Promise<T>;
  confirm(opts: ConfirmOptions): Promise<boolean>;
  alert(opts: AlertOptions): Promise<void>;
  readonly openCount: number;
  closeAll(): void;
}

export type MenuItem =
  | { separator: true }
  | {
      separator?: false;
      label: string;
      hint?: string;
      disabled?: boolean;
      danger?: boolean;
      onClick: () => void;
    };

export interface ContextMenuApi {
  open(x: number, y: number, items: readonly MenuItem[]): void;
  close(): void;
  readonly isOpen: boolean;
}

export interface AssetRuntimeProvider {
  urlOf(assetId: string): string | null;
  has(assetId: string): boolean;
  bytesOf(assetId: string): Uint8Array | null;
  missingIds(project: Project): string[];
  embeddedSize(project: Project): number;
  adopt(assetId: string, bytes: Uint8Array, mime: string): string;
  drop(assetId: string): void;
  clear(): void;
}

export interface PasteLocationTarget {
  nodeId?: string;
  axisId?: string;
  asChild?: boolean;
}

export interface UiActionHooks {
  onDeleteNodes(ids: string[]): void;
  onDeleteAxis(axisId: string): void;
  onDeletePage(pageId: string): void;
  onFollowLink(link: LinkRef, fromNodeId?: string): void;
  onOpenMediaPreview(assetId: string, nodeId?: string): void;
  onRequestImportMedia(nodeId: string, acceptKind?: 'image' | 'av' | 'all'): void;
  onRequestRelinkAssets(assetId?: string): void;
  onRequestEmbedPathAssets(assetIds: string[]): void;
  onOpenNodeContextMenu(ev: MouseEvent, nodeId: string): void;
  onOpenAxisContextMenu(ev: MouseEvent, axisId: string): void;
  onOpenPageTabContextMenu(ev: MouseEvent, pageId: string): void;
  onOpenCanvasContextMenu(ev: MouseEvent): void;
  onCopyNodes(ids?: string[]): void;
  onCutNodes(ids?: string[]): void;
  onDuplicateNodes(ids?: string[]): void;
  onPasteAt(target?: PasteLocationTarget): void;
  onRenameAxis(axisId: string): void;
  onRenamePage(pageId: string): void;
  getFileName(): string;
}
