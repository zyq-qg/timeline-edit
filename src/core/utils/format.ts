import { isDraft } from 'immer';
import type { MediaKind } from '../constants.ts';

const MIME_MAP: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  ogv: 'video/ogg',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  opus: 'audio/opus',
};

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;

export function formatSize(bytes?: number | null): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatTime(value: string | number | Date | null | undefined, withDate = false): string {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number): string => (n < 10 ? `0${n}` : String(n));
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (!withDate) return clock;
  return `${date.getMonth() + 1}-${date.getDate()} ${clock}`;
}

export function ext(name?: string | null): string {
  const m = /\.([^.]+)$/.exec(name || '');
  return m?.[1] ? m[1].toLowerCase() : '';
}

export function cnNum(n: number): string {
  const num = Math.floor(Number(n));
  if (!Number.isFinite(num) || num < 0) return String(n);
  if (num < 10) return CN_DIGITS[num] ?? String(num);
  if (num < 100) {
    const tens = Math.floor(num / 10);
    const ones = num % 10;
    const head = tens === 1 ? '十' : `${CN_DIGITS[tens] ?? ''}十`;
    return head + (ones ? (CN_DIGITS[ones] ?? '') : '');
  }
  return String(num);
}

export function guessMime(name?: string | null, fallback?: string): string {
  const extension = ext(name);
  return (extension && MIME_MAP[extension]) || fallback || 'application/octet-stream';
}

export function isImageMime(mime?: string | null): boolean {
  return /^image\//.test(mime || '');
}

export function isVideoMime(mime?: string | null): boolean {
  return /^video\//.test(mime || '');
}

export function isAudioMime(mime?: string | null): boolean {
  return /^audio\//.test(mime || '');
}

export function mediaKind(mime?: string | null): MediaKind {
  if (isImageMime(mime)) return 'image';
  if (isVideoMime(mime)) return 'video';
  if (isAudioMime(mime)) return 'audio';
  return 'other';
}

export function mediaKindOfFile(file: { name?: string; type?: string }): MediaKind {
  const byMime = mediaKind(file.type);
  if (byMime !== 'other') return byMime;
  return mediaKind(guessMime(file.name));
}

export function safeFileName(name?: string | null): string {
  return (
    String(name || '未命名')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 80) || '未命名'
  );
}

/** 安全设置字典自有属性，兼容 Immer Draft 代理并防止普通对象上 __proto__ 触发原型链赋值 */
export function setOwn<T>(record: Record<string, T>, key: string, value: T): void {
  if (isDraft(record)) {
    if (key === '__proto__') {
      throw new Error('非法标识符：__proto__');
    }
    record[key] = value;
    return;
  }
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

export function hasOwn(record: object, key: string): boolean {
  return Object.hasOwn(record, key);
}
