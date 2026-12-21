import { guessMime, mediaKind } from '../utils/format.ts';

export const LINK_LABEL = '**链接：**';
export const MEDIA_LABEL = '**媒体：**';
export const LINK_LABEL_RE = /^\*\*(链接|媒体)[：:]?\*\*$/;
export const MEDIA_EXT_RE =
  /\.(png|jpe?g|gif|webp|bmp|svg|avif|mp4|webm|mov|m4v|ogv|mkv|mp3|wav|ogg|m4a|aac|flac|opus)$/i;

const ESCAPE_HEAD_RE = /^( {0,3})([#>`~=+\-*_\\\[!<])/;
const ESCAPE_BODY_RE = /^( {0,3})\\([#>`~=+\-*_\\\[!<])/;
const BROKEN_LINK_PREFIX = '〔失效链接：';
const BROKEN_LINK_SUFFIX = '〕';
const BROKEN_LINK_RE = /^([\s\S]*?)〔失效链接：([\s\S]+)〕$/;

/* ------------------------------------------------------------------ */
/* 文本与路径基础工具                                                   */
/* ------------------------------------------------------------------ */

export function normalizeNewlines(text: string | null | undefined): string {
  return String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
}

export function trimBlankLines(text: string): string {
  const lines = text.split('\n');
  while (lines.length > 0 && !(lines[0] ?? '').trim()) lines.shift();
  while (lines.length > 0 && !(lines[lines.length - 1] ?? '').trim()) lines.pop();
  return lines.join('\n');
}

export function stripMdExt(name: string | null | undefined): string {
  return String(name ?? '').replace(/\.(md|markdown)$/i, '');
}

export function isMarkdownName(name: string | null | undefined): boolean {
  return /\.(md|markdown)$/i.test(String(name ?? ''));
}

export function baseName(name: string | null | undefined): string {
  const parts = String(name ?? '').replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] ?? '';
}

export function cleanEntryName(name: string | null | undefined): string {
  return String(name ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
}

export function mediaKindFromName(name: string | null | undefined): 'image' | 'video' | 'audio' | 'file' {
  const kind = mediaKind(guessMime(name));
  return kind === 'other' ? 'file' : kind;
}

/* ------------------------------------------------------------------ */
/* 转义与还原                                                           */
/* ------------------------------------------------------------------ */

/** 对标题做 Markdown ATX 转义：拍平换行，并转义末尾的闭合井号 */
export function escapeHeadingTitle(title: string | null | undefined): string {
  const s = String(title ?? '')
    .replace(/\r\n?/g, ' ')
    .replace(/\n/g, ' ')
    .trim();
  return s.replace(/([ \t])(#+)([ \t]*)$/, '$1\\$2$3');
}

export function unescapeHeadingTitle(title: string | null | undefined): string {
  return String(title ?? '').replace(/\\#/g, '#');
}

/** 对链接文本或图片 alt 文本做转义 */
export function escapeLinkText(text: string | null | undefined): string {
  return String(text ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\r\n?/g, ' ')
    .replace(/\n/g, ' ');
}

export function unescapeLinkText(text: string | null | undefined): string {
  const s = String(text ?? '');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (ch === '\\' && i + 1 < s.length) {
      const next = s.charAt(i + 1);
      if (next === '\\' || next === '[' || next === ']') {
        out += next;
        i++;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/** 单行正文纯文本转义：对前导 0-3 空格后的块级结构字符加反斜杠 */
export function escapePlainLine(line: string): string {
  const m = ESCAPE_HEAD_RE.exec(line);
  if (!m) return line;
  const lead = m[1] ?? '';
  return `${lead}\\${line.slice(lead.length)}`;
}

/** 单行正文纯文本还原 */
export function unescapePlainLine(line: string): string {
  const m = ESCAPE_BODY_RE.exec(line);
  if (!m) return line;
  const lead = m[1] ?? '';
  return `${lead}${line.slice(lead.length + 1)}`;
}

/** 多行正文纯文本转义（确保正文里的 `#`、`![x](y)`、代码围栏等不会变成结构） */
export function escapeMarkdownBody(text: string | null | undefined): string {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(escapePlainLine)
    .join('\n');
}

/** 多行正文纯文本还原 */
export function unescapeMarkdownBody(text: string | null | undefined): string {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(unescapePlainLine)
    .join('\n');
}

/** 渲染第 7 层及更深降级节点的加粗标题行 */
export function renderDowngradedTitle(title: string | null | undefined): string {
  const t = String(title || '未命名节点')
    .replace(/\r\n?/g, ' ')
    .replace(/\n/g, ' ')
    .replace(/\*/g, '\\*');
  const line = `**${t}**`;
  return LINK_LABEL_RE.test(line) ? `\\${line}` : line;
}

/* ------------------------------------------------------------------ */
/* 失效链接特殊文本                                                     */
/* ------------------------------------------------------------------ */

export interface TargetLocationInfo {
  kind: 'node' | 'axis';
  title: string;
  axisTitle?: string;
  pageTitle?: string;
  unfiled?: boolean;
}

export type BrokenLinkDetail =
  | {
      kind: 'external-node';
      targetTitle: string;
      targetAxisTitle?: string;
      targetPageTitle?: string;
      targetUnfiled?: boolean;
    }
  | {
      kind: 'external-axis';
      targetAxisTitle: string;
      targetPageTitle?: string;
    }
  | {
      kind: 'deep-target';
      targetTitle: string;
      targetAxisTitle: string;
    }
  | { kind: 'broken-node' }
  | { kind: 'unknown-type' }
  | { kind: 'unimported-file'; path: string }
  | { kind: 'missing-anchor'; slug: string }
  | { kind: 'missing-file-anchor'; slug: string }
  | { kind: 'self-link' }
  | { kind: 'empty-target' };

export function formatTargetLocation(info: TargetLocationInfo): string {
  if (info.kind === 'node') {
    const where = info.unfiled
      ? '未归类节点'
      : info.axisTitle
        ? `时间轴《${info.axisTitle}》${info.pageTitle ? `（页面《${info.pageTitle}》）` : ''}`
        : '';
    return `节点「${info.title}」${where ? `（${where}）` : ''}`;
  }
  return `时间轴《${info.axisTitle || info.title}》${info.pageTitle ? `（页面《${info.pageTitle}》）` : ''}`;
}

export function formatBrokenLinkReason(detail: BrokenLinkDetail): string {
  switch (detail.kind) {
    case 'deep-target':
      return `目标已降级为正文 → 节点「${detail.targetTitle}」（时间轴《${detail.targetAxisTitle}》）`;
    case 'broken-node':
      return '目标节点不存在';
    case 'external-node':
      return `目标未导出 → ${formatTargetLocation({
        kind: 'node',
        title: detail.targetTitle,
        axisTitle: detail.targetAxisTitle,
        pageTitle: detail.targetPageTitle,
        unfiled: detail.targetUnfiled,
      })}`;
    case 'external-axis':
      return `目标未导出 → ${formatTargetLocation({
        kind: 'axis',
        title: detail.targetAxisTitle,
        axisTitle: detail.targetAxisTitle,
        pageTitle: detail.targetPageTitle,
      })}`;
    case 'unimported-file':
      return `目标文件未一并导入（${detail.path}）`;
    case 'missing-anchor':
      return `找不到标题锚点 #${detail.slug}`;
    case 'missing-file-anchor':
      return `目标文件中找不到标题锚点 #${detail.slug}`;
    case 'self-link':
      return '不能链接到节点自身';
    case 'empty-target':
      return '链接地址为空';
    case 'unknown-type':
      return '未知的链接类型';
  }
}

/**
 * 生成失效链接特殊文本，严格对齐旧版文案：
 * `显示文字〔失效链接：原因〕`
 */
export function formatBrokenLinkText(
  label: string,
  reasonOrDetail: string | BrokenLinkDetail
): string {
  const reason =
    typeof reasonOrDetail === 'string'
      ? reasonOrDetail
      : formatBrokenLinkReason(reasonOrDetail);
  return `${label}${BROKEN_LINK_PREFIX}${reason}${BROKEN_LINK_SUFFIX}`;
}

export function isBrokenLinkText(text: string | null | undefined): boolean {
  return parseBrokenLinkText(text) !== null;
}

export function parseBrokenLinkText(
  text: string | null | undefined
): { label: string; reason: string } | null {
  const s = String(text ?? '');
  const m = BROKEN_LINK_RE.exec(s);
  if (!m || !m[2]) return null;
  return {
    label: m[1] ?? '',
    reason: m[2],
  };
}

/* ------------------------------------------------------------------ */
/* URL 与相对路径工具                                                   */
/* ------------------------------------------------------------------ */

export function encodeDestPath(path: string | null | undefined): string {
  return String(path ?? '')
    .split('/')
    .map((seg) => {
      if (seg === '.' || seg === '..') return seg;
      return seg
        .replace(/%/g, '%25')
        .replace(/[ ()<>#?\[\]`"]/g, (ch) => {
          return `%${(`0${ch.charCodeAt(0).toString(16).toUpperCase()}`).slice(-2)}`;
        });
    })
    .join('/');
}

export function decodeDestPath(dest: string | null | undefined): string {
  const s = String(dest ?? '');
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function encodeWebDest(url: string | null | undefined): string {
  return String(url ?? '')
    .trim()
    .replace(/ /g, '%20')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E');
}

export function normalizeWebTarget(target: string | null | undefined): string {
  const s = String(target ?? '').trim();
  if (!s) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  return `https://${s.replace(/^\/+/, '')}`;
}

function encodePathForUrl(path: string): string {
  return String(path || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((seg, i) => {
      if (i === 0 && /^[A-Za-z]:$/.test(seg)) return seg;
      return encodeURIComponent(seg);
    })
    .join('/');
}

export function toFileUrl(path: string | null | undefined): string {
  const p = String(path ?? '').replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(p)) return `file:///${encodePathForUrl(p)}`;
  if (p.startsWith('//')) return `file:${encodePathForUrl(p)}`;
  if (p.startsWith('/')) return `file://${encodePathForUrl(p)}`;
  return `file:///${encodePathForUrl(p)}`;
}

export function fromFileUrl(dest: string | null | undefined): string {
  const raw = String(dest ?? '');
  // file://server/share -> \\server\share
  const host = /^file:\/\/([^/].*)$/i.exec(raw);
  if (host && host[1]) {
    return `\\\\${decodeDestPath(host[1]).replace(/\//g, '\\')}`;
  }
  let s = raw.replace(/^file:\/\//i, '');
  if (s.startsWith('/')) s = s.slice(1);
  const decoded = decodeDestPath(s);
  if (/^[A-Za-z]:\//.test(decoded)) return decoded.replace(/\//g, '\\');
  return decoded.startsWith('/') ? decoded : `/${decoded}`;
}

export function isAbsoluteLocalPath(dest: string | null | undefined): boolean {
  const s = String(dest ?? '');
  return (
    /^[A-Za-z]:[\\/]/.test(s) ||
    /^\\\\/.test(s) ||
    (s.startsWith('/') && !s.startsWith('//'))
  );
}

export function relativePath(fromFile: string, toFile: string): string {
  const fromDir = String(fromFile || '').split('/').slice(0, -1);
  const to = String(toFile || '').split('/');
  let common = 0;
  while (
    common < fromDir.length &&
    common < to.length - 1 &&
    fromDir[common] === to[common]
  ) {
    common++;
  }
  const up = fromDir.length - common;
  const out: string[] = [];
  for (let i = 0; i < up; i++) out.push('..');
  const rest = to.slice(common).join('/');
  return `${out.length > 0 ? `${out.join('/')}/` : './'}${rest}`;
}

export function resolveRelativePath(fromFile: string, rel: string): string {
  const base = String(fromFile || '').split('/').slice(0, -1);
  const parts = String(rel || '').replace(/\\/g, '/').split('/');
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') base.pop();
    else base.push(part);
  }
  return base.join('/');
}

/* ------------------------------------------------------------------ */
/* 行内链接/图片解析                                                    */
/* ------------------------------------------------------------------ */

export interface InlineLinkRef {
  image: boolean;
  label: string;
  dest: string;
  start: number;
  end: number;
}

export function parseInlineLinkAt(text: string, start: number): InlineLinkRef | null {
  const image = text.charAt(start) === '!';
  const open = image ? start + 1 : start;
  if (text.charAt(open) !== '[') return null;

  let i = open + 1;
  let label = '';
  let closed = false;
  for (; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === '\\' && i + 1 < text.length) {
      label += ch + text.charAt(i + 1);
      i++;
      continue;
    }
    if (ch === '[') return null;
    if (ch === ']') {
      closed = true;
      break;
    }
    label += ch;
  }
  if (!closed) return null;

  i++;
  if (text.charAt(i) !== '(') return null;
  i++;
  while (text.charAt(i) === ' ' || text.charAt(i) === '\t') i++;

  let dest = '';
  if (text.charAt(i) === '<') {
    i++;
    let angleClosed = false;
    for (; i < text.length; i++) {
      const ac = text.charAt(i);
      if (ac === '\\' && i + 1 < text.length) {
        dest += text.charAt(i + 1);
        i++;
        continue;
      }
      if (ac === '>') {
        angleClosed = true;
        i++;
        break;
      }
      if (ac === '\n') return null;
      dest += ac;
    }
    if (!angleClosed) return null;
  } else {
    let depth = 0;
    for (; i < text.length; i++) {
      const c = text.charAt(i);
      if (c === '\\' && i + 1 < text.length) {
        dest += text.charAt(i + 1);
        i++;
        continue;
      }
      if (c === '(') {
        depth++;
        dest += c;
        continue;
      }
      if (c === ')') {
        if (depth === 0) break;
        depth--;
        dest += c;
        continue;
      }
      if (/\s/.test(c)) break;
      dest += c;
    }
  }

  while (text.charAt(i) === ' ' || text.charAt(i) === '\t') i++;
  const q = text.charAt(i);
  if (q === '"' || q === "'") {
    i++;
    while (i < text.length && text.charAt(i) !== q) {
      if (text.charAt(i) === '\\' && i + 1 < text.length) i++;
      i++;
    }
    if (text.charAt(i) === q) i++;
    while (text.charAt(i) === ' ' || text.charAt(i) === '\t') i++;
  }
  if (text.charAt(i) !== ')') return null;
  i++;

  return { image, label, dest, start, end: i };
}

export function parseLinkLine(line: string): InlineLinkRef | null {
  const trimmed = String(line || '').trim();
  if (!trimmed) return null;
  const parsed = parseInlineLinkAt(trimmed, 0);
  if (!parsed) return null;
  if (trimmed.slice(parsed.end).trim()) return null;
  return parsed;
}

export function findInlineRefs(text: string): InlineLinkRef[] {
  const out: InlineLinkRef[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if ((ch === '!' || ch === '[') && (i === 0 || text.charAt(i - 1) !== '\\')) {
      const parsed = parseInlineLinkAt(text, i);
      if (parsed) {
        out.push(parsed);
        i = parsed.end;
        continue;
      }
    }
    i++;
  }
  return out;
}

export function isLocalMediaDest(dest: string | null | undefined): boolean {
  const d = String(dest ?? '');
  if (/^(https?:|data:|blob:)/i.test(d)) return false;
  const clean = d.split('#')[0]?.split('?')[0] ?? '';
  return MEDIA_EXT_RE.test(clean);
}

export function mediaKindFromLabel(label: string | null | undefined): 'video' | 'audio' | '' {
  const s = String(label ?? '').trim();
  if (/^视频(?:[：:]|$)/.test(s)) return 'video';
  if (/^音频(?:[：:]|$)/.test(s)) return 'audio';
  return '';
}
