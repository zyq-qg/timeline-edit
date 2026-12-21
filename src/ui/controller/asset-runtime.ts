import { hasOwn, type Project } from '../../core/index.ts';
import type { AssetRuntimeProvider } from '../types.ts';

interface RuntimeAssetEntry {
  bytes: Uint8Array;
  mime: string;
  size: number;
  url: string | null;
}

function toBlobPart(bytes: Uint8Array): BlobPart {
  // 保证传入 Blob 构造器的视图拥有独立 ArrayBuffer 类型（满足 strict DOM lib）
  if (bytes.buffer instanceof ArrayBuffer) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  return bytes.slice();
}

/**
 * 会话内素材运行时缓存：管理二进制字节与惰性 ObjectURL。
 * adopt / drop / clear 时自动释放旧 ObjectURL，避免内存泄漏。
 */
export function createAssetRuntime(): AssetRuntimeProvider {
  const entries = new Map<string, RuntimeAssetEntry>();

  function revokeEntryUrl(entry: RuntimeAssetEntry | undefined): void {
    if (entry && entry.url) {
      URL.revokeObjectURL(entry.url);
      entry.url = null;
    }
  }

  function adopt(assetId: string, bytes: Uint8Array, mime: string): string {
    const existing = entries.get(assetId);
    revokeEntryUrl(existing);
    const normalizedMime = mime || 'application/octet-stream';
    const url = URL.createObjectURL(new Blob([toBlobPart(bytes)], { type: normalizedMime }));
    entries.set(assetId, {
      bytes,
      mime: normalizedMime,
      size: bytes.byteLength,
      url,
    });
    return url;
  }

  function has(assetId: string): boolean {
    return entries.has(assetId);
  }

  function bytesOf(assetId: string): Uint8Array | null {
    return entries.get(assetId)?.bytes ?? null;
  }

  function urlOf(assetId: string): string | null {
    const entry = entries.get(assetId);
    if (!entry) return null;
    if (!entry.url) {
      entry.url = URL.createObjectURL(new Blob([toBlobPart(entry.bytes)], { type: entry.mime }));
    }
    return entry.url;
  }

  function drop(assetId: string): void {
    const entry = entries.get(assetId);
    if (!entry) return;
    revokeEntryUrl(entry);
    entries.delete(assetId);
  }

  function clear(): void {
    for (const entry of entries.values()) {
      revokeEntryUrl(entry);
    }
    entries.clear();
  }

  function missingIds(project: Project): string[] {
    return Object.keys(project.assets).filter((id) => !entries.has(id));
  }

  function embeddedSize(project: Project): number {
    let total = 0;
    for (const id of Object.keys(project.assets)) {
      if (!hasOwn(project.assets, id)) continue;
      const asset = project.assets[id];
      if (asset && asset.mode === 'embed') {
        total += entries.get(id)?.size ?? 0;
      }
    }
    return total;
  }

  return {
    urlOf,
    has,
    bytesOf,
    missingIds,
    embeddedSize,
    adopt,
    drop,
    clear,
  };
}
