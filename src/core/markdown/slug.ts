import { hasOwn, setOwn } from '../utils/format.ts';

const RESERVED_WIN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_SAFE_NAME_LEN = 80;

export interface Slugger {
  next(title: string): string;
  has(slug: string): boolean;
  reset(): void;
}

export interface NameDeduper {
  next(base: string, ext?: string): string;
  has(candidate: string): boolean;
  reset(): void;
}

/**
 * GitHub 风格锚点生成：
 * - 保留中文与各类 Unicode 字母、数字、组合标记、下划线与连字符
 * - 空白转为 `-`
 * - 剥离标点符号
 * - 结果为空时回退为 `'section'`
 */
export function slugify(title: string | null | undefined): string {
  let s = String(title ?? '').trim().toLowerCase();
  s = s.replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '');
  s = s.replace(/\s+/g, '-');
  return s || 'section';
}

/** 在同一文件内分配唯一锚点：重名依次追加 `-1`、`-2` ... */
export function uniqueSlug(
  title: string | null | undefined,
  used: Record<string, boolean>
): string {
  const base = slugify(title);
  let slug = base;
  let n = 1;
  while (hasOwn(used, slug)) {
    slug = `${base}-${n}`;
    n++;
  }
  setOwn(used, slug, true);
  return slug;
}

/** 创建一个独立的同文件锚点分配器（重名依次追加 `-1`、`-2` ...） */
export function createSlugger(): Slugger {
  const used = new Set<string>();
  return {
    next(title: string): string {
      const base = slugify(title);
      let slug = base;
      let n = 1;
      while (used.has(slug)) {
        slug = `${base}-${n}`;
        n++;
      }
      used.add(slug);
      return slug;
    },
    has(slug: string): boolean {
      return used.has(slug);
    },
    reset(): void {
      used.clear();
    },
  };
}

/**
 * 清洗用于导出的文件名/目录名：
 * - 替换非法文件名字符及 Markdown 特殊字符 `#%[](){}\``
 * - 合并连续空白，去除首尾点与尾部空白/点
 * - 避开 Windows 保留名 `CON/PRN/AUX/NUL/COM1-9/LPT1-9`
 * - 截断至 80 字符（并再次去除截断后尾部点/空白）
 */
export function safeMdName(name: string | null | undefined, fallback = '未命名'): string {
  const fb = fallback || '未命名';
  let s = String(name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/[#%\[\](){}`]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '');
  if (!s) s = fb;
  if (RESERVED_WIN.test(s)) s = `_${s}`;
  return s.slice(0, MAX_SAFE_NAME_LEN).replace(/[ .]+$/g, '') || fb;
}

/**
 * 同一目录下大小写不敏感的重名编号：重名依次追加 ` (2)`、` (3)` ...
 * `used` 支持 `Set<string>` 或普通字典对象 `Record<string, boolean>`。
 */
export function dedupeMdName(
  base: string,
  ext: string,
  used: Set<string> | Record<string, boolean>
): string {
  const isSet = used instanceof Set;
  const hasKey = (key: string): boolean => (isSet ? used.has(key) : hasOwn(used, key));
  const markKey = (key: string): void => {
    if (isSet) used.add(key);
    else setOwn(used, key, true);
  };

  let candidate = `${base}${ext}`;
  let n = 2;
  while (hasKey(candidate.toLowerCase())) {
    candidate = `${base} (${n})${ext}`;
    n++;
  }
  markKey(candidate.toLowerCase());
  return candidate;
}

/** 创建一个独立的同目录重名编号分配器（大小写不敏感） */
export function createNameDeduper(): NameDeduper {
  const used = new Set<string>();
  return {
    next(base: string, ext = ''): string {
      return dedupeMdName(base, ext, used);
    },
    has(candidate: string): boolean {
      return used.has(candidate.toLowerCase());
    },
    reset(): void {
      used.clear();
    },
  };
}
