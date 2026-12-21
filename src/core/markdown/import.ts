import { marked } from 'marked';
import { DEFAULT_CONNECTOR, FORMAT, VERSION } from '../constants.ts';
import type { Asset, Axis, LinkRef, Page, Project, TimelineNode } from '../model/types.ts';
import type { TimelineStore } from '../store/store.ts';
import { ext, guessMime, hasOwn, setOwn } from '../utils/format.ts';
import { uid } from '../utils/id.ts';
import type { ZipOutputEntry } from '../zip/zip.ts';
import {
  LINK_LABEL_RE,
  baseName,
  cleanEntryName,
  decodeDestPath,
  formatBrokenLinkReason,
  formatBrokenLinkText,
  fromFileUrl,
  isAbsoluteLocalPath,
  isLocalMediaDest,
  isMarkdownName,
  mediaKindFromLabel,
  mediaKindFromName,
  normalizeNewlines,
  parseLinkLine,
  resolveRelativePath,
  stripMdExt,
  trimBlankLines,
  unescapeHeadingTitle,
  unescapeLinkText,
  unescapePlainLine,
} from './escape.ts';
import { createSlugger } from './slug.ts';

export type MarkdownArchiveLevel = 'axis' | 'page' | 'project';

export interface MarkdownArchiveAxis {
  title: string;
  path: string;
  text: string;
  /** 键为相对 md 所在目录的路径（例如 `assets/cover.png`） */
  assets: Record<string, Uint8Array>;
}

export interface MarkdownArchivePage {
  title: string;
  axes: MarkdownArchiveAxis[];
}

export interface MarkdownArchiveSource {
  level: MarkdownArchiveLevel;
  title: string;
  pages: MarkdownArchivePage[];
  warnings: string[];
}

export interface ParsedMediaRef {
  kind: 'image' | 'video' | 'audio' | 'file';
  caption: string;
  dest: string;
  raw: string;
  inSection: boolean;
  start?: number;
  end?: number;
}

export interface ParsedRawLink {
  label: string;
  dest: string;
}

export interface ParsedMarkdownNode {
  title: string;
  depth: number;
  time: string;
  body: string;
  links: ParsedRawLink[];
  media: ParsedMediaRef[];
  children: ParsedMarkdownNode[];
  isPreamble?: boolean;
}

export interface ParseMarkdownOptions {
  /** 为 true 时，同时检测普通正文里独立成行的图片或本地音视频引用 */
  extractBodyMedia?: boolean;
}

export interface ParsedMarkdownResult {
  nodes: ParsedMarkdownNode[];
  warnings: string[];
}

export interface CollectedMediaRef {
  nodeTitle: string;
  kind: 'image' | 'video' | 'audio' | 'file';
  caption: string;
  dest: string;
  raw: string;
  inSection: boolean;
}

export type ImportMediaStrategy = 'embed' | 'downgrade';

export interface ImportMediaFileInput {
  name: string;
  bytes: Uint8Array;
  mime?: string;
}

export interface PrepareMarkdownImportOptions {
  /** 是否提取普通 md 正文里独立成行的图片/音视频引用 */
  bodyMedia?: boolean;
  /** 媒体处理策略：`'embed'`（默认，匹配导入为 embed 素材）或 `'downgrade'`（保留为普通正文） */
  mediaStrategy?: ImportMediaStrategy;
  /** 等价于 `mediaStrategy: 'downgrade'` */
  downgradeMedia?: boolean;
  /** 本地匹配文件映射（按文件名或相对路径匹配） */
  mediaFiles?:
    | Record<string, ImportMediaFileInput>
    | ReadonlyMap<string, ImportMediaFileInput>;
}

export interface EmbeddedAssetPayload {
  bytes: Uint8Array;
  mime: string;
  name: string;
}

export interface MarkdownImportStats {
  pages: number;
  axes: number;
  nodes: number;
  media: number;
  links: number;
}

export interface PreparedMarkdownImport {
  level: MarkdownArchiveLevel;
  title: string;
  pages: Page[];
  nodes: Record<string, TimelineNode>;
  assets: Record<string, Asset>;
  embeddedAssets: Map<string, EmbeddedAssetPayload>;
  warnings: string[];
  stats: MarkdownImportStats;
}

export interface ApplyMarkdownImportOptions {
  /** `'replace'` 打开为未保存项目；`'append'` 追加到指定页/新建页（默认 `'append'`） */
  mode?: 'replace' | 'append';
  /** replace 模式下的项目标题（默认取 `imported.title`） */
  projectTitle?: string;
  /** append 模式且未指定 `createNewPage` 时的目标页面 ID（仅对 axis 级有效） */
  targetPageId?: string;
  /** append 模式下是否新建页面承载导入内容 */
  createNewPage?: boolean;
  /** 新建页面或替换空白页时使用的自定义页面名 */
  newPageTitle?: string;
  /** 自定义撤销步名称 */
  undoLabel?: string;
}

export interface ApplyMarkdownImportResult {
  addedPages: string[];
  addedAxes: string[];
  addedNodes: string[];
  embeddedAssets: Map<string, EmbeddedAssetPayload>;
  warnings: string[];
}

/* ------------------------------------------------------------------ */
/* Zip 结构识别                                                         */
/* ------------------------------------------------------------------ */

function shouldIgnoreEntry(name: string): boolean {
  const parts = name.split('/');
  if (parts.includes('__MACOSX')) return true;
  const base = parts[parts.length - 1] ?? '';
  return !base || base === '.DS_Store' || base.startsWith('._');
}

/**
 * 识别 Markdown zip 包的三级目录结构（忽略 `__MACOSX`、`.DS_Store`、`._*`）：
 * - `'axis'`：根目录恰好一个 `.md`（+ 可选 `assets/`）
 * - `'page'`：根目录恰好一个文件夹，内含 `.md`（+ 可选 `assets/`）
 * - `'project'`：根目录恰好一个项目文件夹 / 页面文件夹 / `.md`（+ 各页可选 `assets/`）
 * 畸形混合结构抛出明确的中文 `Error`。
 */
export function inspectMarkdownZipEntries(
  entries: readonly ZipOutputEntry[]
): MarkdownArchiveSource {
  const list: Array<{ name: string; bytes: Uint8Array }> = [];
  for (const entry of entries) {
    const name = cleanEntryName(entry.name);
    if (!name || name.endsWith('/')) continue;
    if (shouldIgnoreEntry(name)) continue;
    list.push({ name, bytes: entry.bytes });
  }
  if (list.length === 0) {
    throw new Error('这个 zip 是空的');
  }

  const decoder = new TextDecoder('utf-8');
  const textOf = (entry: { bytes: Uint8Array }): string => decoder.decode(entry.bytes);
  const buildAssetMap = (prefix: string): Record<string, Uint8Array> => {
    const map: Record<string, Uint8Array> = {};
    for (const e of list) {
      if (e.name.startsWith(prefix)) {
        const rel = e.name.slice(prefix.length);
        if (rel && !rel.endsWith('/')) {
          setOwn(map, `assets/${rel}`, e.bytes);
        }
      }
    }
    return map;
  };
  const mdTitle = (name: string): string => stripMdExt(baseName(name));

  const rootFiles: Array<{ name: string; bytes: Uint8Array }> = [];
  const topDirs: string[] = [];
  const topSeen = new Set<string>();
  for (const e of list) {
    const parts = e.name.split('/');
    if (parts.length === 1) {
      rootFiles.push(e);
    } else {
      const top = parts[0]!;
      if (!topSeen.has(top)) {
        topSeen.add(top);
        topDirs.push(top);
      }
    }
  }

  const rootMd = rootFiles.filter((e) => isMarkdownName(e.name));
  const otherTopDirs = topDirs.filter((d) => d !== 'assets');

  // 时间轴级：根目录恰好一个 md（+ 可选 assets/）
  if (rootMd.length === 1 && otherTopDirs.length === 0) {
    const firstMd = rootMd[0]!;
    const title = mdTitle(firstMd.name);
    return {
      level: 'axis',
      title,
      pages: [
        {
          title,
          axes: [
            {
              title,
              path: firstMd.name,
              text: textOf(firstMd),
              assets: buildAssetMap('assets/'),
            },
          ],
        },
      ],
      warnings: [],
    };
  }

  // 页面级 / 项目级：根目录恰好一个文件夹且无散落 md
  if (rootMd.length === 0 && topDirs.length === 1) {
    const folder = topDirs[0]!;
    const folderPrefix = `${folder}/`;
    const inside: Array<{ rest: string; parts: string[]; entry: { name: string; bytes: Uint8Array } }> = [];
    const subDirs: string[] = [];
    const subSeen = new Set<string>();

    for (const e of list) {
      if (!e.name.startsWith(folderPrefix)) continue;
      const rest = e.name.slice(folderPrefix.length);
      const parts = rest.split('/');
      inside.push({ rest, parts, entry: e });
      if (parts.length > 1) {
        const sub = parts[0]!;
        if (!subSeen.has(sub)) {
          subSeen.add(sub);
          subDirs.push(sub);
        }
      }
    }

    const directMd = inside.filter((x) => x.parts.length === 1 && isMarkdownName(x.rest));
    const directAssets = buildAssetMap(`${folder}/assets/`);
    // 页面级时子文件夹只允许 assets；项目级允许页面本身命名为 assets
    const contentSubDirs = subDirs.filter((d) => d !== 'assets');

    if (directMd.length > 0 && contentSubDirs.length === 0) {
      return {
        level: 'page',
        title: folder,
        pages: [
          {
            title: folder,
            axes: directMd.map((x) => ({
              title: mdTitle(x.rest),
              path: `${folder}/${x.rest}`,
              text: textOf(x.entry),
              assets: directAssets,
            })),
          },
        ],
        warnings: [],
      };
    }

    if (directMd.length === 0 && subDirs.length > 0) {
      const pages: MarkdownArchivePage[] = [];
      for (const pageFolder of subDirs) {
        const pagePrefix = `${folder}/${pageFolder}/`;
        const axes: MarkdownArchiveAxis[] = [];
        const assets = buildAssetMap(`${pagePrefix}assets/`);
        for (const x of inside) {
          if (!x.rest.startsWith(`${pageFolder}/`)) continue;
          const rest2 = x.rest.slice(pageFolder.length + 1);
          if (!rest2.includes('/') && isMarkdownName(rest2)) {
            axes.push({
              title: mdTitle(rest2),
              path: `${pagePrefix}${rest2}`,
              text: textOf(x.entry),
              assets,
            });
          }
        }
        if (axes.length > 0) {
          pages.push({ title: pageFolder, axes });
        }
      }
      if (pages.length > 0) {
        return { level: 'project', title: folder, pages, warnings: [] };
      }
    }
  }

  throw new Error(
    '无法识别的 Markdown zip 结构：需要时间轴级（根目录一个 md，可带 assets/）、' +
      '页面级（一个页面文件夹，里面是 md）或项目级（项目文件夹 / 页面文件夹 / md）'
  );
}

/* ------------------------------------------------------------------ */
/* Markdown 解析（基于 marked.lexer + 行级结构化区块解析）               */
/* ------------------------------------------------------------------ */

const ATX_HEADING_RE = /^( {0,3})(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;

interface FenceState {
  char: '`' | '~';
  length: number;
}

function matchOpenFence(line: string): FenceState | null {
  const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  if (!m || !m[1]) return null;
  const seq = m[1];
  const char = seq.charAt(0) === '`' ? '`' : '~';
  // CommonMark: 反引号围栏的 info string 中不能包含反引号
  if (char === '`' && line.slice(m[0].length).includes('`')) return null;
  return { char, length: seq.length };
}

function isClosingFence(line: string, fence: FenceState): boolean {
  const trimmed = line.replace(/^ {0,3}/, '');
  const re = fence.char === '`' ? /^(`{3,})[ \t]*$/ : /^(~{3,})[ \t]*$/;
  const m = re.exec(trimmed);
  return Boolean(m && m[1] && m[1].length >= fence.length);
}

function parseSectionLines(
  rawLines: string[],
  opts: ParseMarkdownOptions
): { time: string; body: string; links: ParsedRawLink[]; media: ParsedMediaRef[] } {
  let start = 0;
  while (start < rawLines.length && !(rawLines[start] ?? '').trim()) start++;
  let end = rawLines.length;
  while (end > start && !(rawLines[end - 1] ?? '').trim()) end--;
  let lines = rawLines.slice(start, end);

  let time = '';
  const firstLine = lines[0];
  if (firstLine !== undefined && /^ {0,3}> ?时刻[：:]/.test(firstLine)) {
    time = firstLine.replace(/^ {0,3}> ?时刻[：:]\s?/, '').trim();
    lines = lines.slice(1);
    while (lines.length > 0 && !(lines[0] ?? '').trim()) lines.shift();
  }

  const bodyLines: string[] = [];
  const bodyTail: string[] = [];
  const links: ParsedRawLink[] = [];
  let media: ParsedMediaRef[] = [];
  let mode: 'body' | 'media' | 'links' = 'body';
  let fence: FenceState | null = null;
  const rawMediaCandidates = new Set<string>();

  for (const line of lines) {
    if (fence) {
      if (mode === 'body') bodyLines.push(line);
      else bodyTail.push(line);
      if (isClosingFence(line, fence)) fence = null;
      continue;
    }

    const open = matchOpenFence(line);
    if (open && mode === 'body') {
      fence = open;
      bodyLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    const labelMatch = LINK_LABEL_RE.exec(trimmed);
    if (labelMatch) {
      mode = labelMatch[1] === '媒体' ? 'media' : 'links';
      continue;
    }

    if (mode === 'media') {
      if (!trimmed) continue;
      const parsedMedia = parseLinkLine(trimmed);
      if (parsedMedia) {
        let kind: ParsedMediaRef['kind'];
        let caption: string;
        if (parsedMedia.image) {
          kind = 'image';
          caption = unescapeLinkText(parsedMedia.label);
        } else {
          kind = mediaKindFromLabel(parsedMedia.label) || mediaKindFromName(parsedMedia.dest);
          const rawLabel = unescapeLinkText(parsedMedia.label);
          const mm = /^(视频|音频)[：:]?(.*)$/.exec(rawLabel);
          caption = mm ? (mm[2] ?? '') : rawLabel;
        }
        media.push({
          kind,
          caption,
          dest: parsedMedia.dest,
          raw: trimmed,
          inSection: true,
        });
      } else {
        bodyTail.push(line);
      }
      continue;
    }

    if (mode === 'links') {
      if (!trimmed) continue;
      const bullet = /^[-*+]\s+(.*)$/.exec(trimmed);
      if (bullet && bullet[1] !== undefined) {
        const parsedLink = parseLinkLine(bullet[1]);
        if (parsedLink && !parsedLink.image) {
          links.push({
            label: unescapeLinkText(parsedLink.label),
            dest: parsedLink.dest,
          });
          continue;
        }
      }
      bodyTail.push(line);
      continue;
    }

    if (opts.extractBodyMedia) {
      if (trimmed && (trimmed.startsWith('!') || trimmed.startsWith('['))) {
        rawMediaCandidates.add(trimmed);
      }
    }
    bodyLines.push(unescapePlainLine(line));
  }

  let body = trimBlankLines(bodyLines.join('\n'));
  const tail = trimBlankLines(bodyTail.join('\n'));
  if (tail) {
    body = body ? `${body}\n\n${tail}` : tail;
  }

  // 普通 Markdown 正文里独立成行的图片 / 本地音视频引用检测（跳过代码围栏与转义行）
  if (opts.extractBodyMedia && body) {
    const bodyMedia: ParsedMediaRef[] = [];
    let offset = 0;
    let bodyFence: FenceState | null = null;
    for (const bodyLine of body.split('\n')) {
      if (bodyFence) {
        if (isClosingFence(bodyLine, bodyFence)) bodyFence = null;
        offset += bodyLine.length + 1;
        continue;
      }
      const open = matchOpenFence(bodyLine);
      if (open) {
        bodyFence = open;
        offset += bodyLine.length + 1;
        continue;
      }

      const trimmedLine = bodyLine.trim();
      if (!trimmedLine || !rawMediaCandidates.has(trimmedLine)) {
        offset += bodyLine.length + 1;
        continue;
      }
      const lead = bodyLine.indexOf(trimmedLine);
      const ref =
        trimmedLine.startsWith('!') || trimmedLine.startsWith('[')
          ? parseLinkLine(trimmedLine)
          : null;
      if (
        ref &&
        (ref.image || mediaKindFromLabel(ref.label) || isLocalMediaDest(ref.dest))
      ) {
        let refKind: ParsedMediaRef['kind'];
        let refCaption: string;
        if (ref.image) {
          refKind = 'image';
          refCaption = unescapeLinkText(ref.label);
        } else {
          const lab = unescapeLinkText(ref.label);
          refKind = mediaKindFromLabel(lab) || mediaKindFromName(ref.dest);
          const m2 = /^(视频|音频)[：:]?(.*)$/.exec(lab);
          refCaption = m2 ? (m2[2] ?? '') : lab;
        }
        bodyMedia.push({
          kind: refKind,
          caption: refCaption,
          dest: ref.dest,
          raw: trimmedLine,
          inSection: false,
          start: offset + lead,
          end: offset + lead + trimmedLine.length,
        });
      }
      offset += bodyLine.length + 1;
    }
    media = bodyMedia.concat(media);
  }

  return { time, body, links, media };
}

interface InternalParsedNode {
  title: string;
  depth: number;
  children: InternalParsedNode[];
  chunks: string[];
}

/**
 * 解析单条时间轴 Markdown 为节点树。
 * 使用 `marked.lexer` 切分顶层块，天然忽略代码围栏（```` ``` ```` / `~~~`）与引用块内的 `#`，
 * 仅将 ATX H1–H6 标题转换为节点（跳级标题挂到最近上级），首个标题之前的非空内容保留为顶层「前言」节点并记警告。
 */
export function parseMarkdown(
  text: string,
  options?: ParseMarkdownOptions
): ParsedMarkdownResult {
  const opts = options ?? {};
  const normalized = normalizeNewlines(text);
  const tokens = marked.lexer(normalized, { gfm: true, breaks: false });

  const roots: InternalParsedNode[] = [];
  const stack: InternalParsedNode[] = [];
  const preambleChunks: string[] = [];
  const warnings: string[] = [];
  let current: InternalParsedNode | null = null;

  const pushNode = (node: InternalParsedNode): InternalParsedNode => {
    while (stack.length > 0 && stack[stack.length - 1]!.depth >= node.depth) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
    return node;
  };

  for (const token of tokens) {
    if (token.type === 'heading') {
      const firstLine = token.raw.split('\n', 1)[0] ?? '';
      const headingMatch = ATX_HEADING_RE.exec(firstLine);
      if (headingMatch && headingMatch[2]) {
        let title = headingMatch[3] ?? '';
        // 去掉未转义的 ATX 闭合井号（前面必须有空白）
        title = title.replace(/[ \t]+#+[ \t]*$/, '');
        title = unescapeHeadingTitle(title).trim();
        const node = pushNode({
          title,
          depth: headingMatch[2].length,
          children: [],
          chunks: [],
        });
        current = node;
        // token.raw 可能携带紧随标题后的空行（如 `\n\n`），保留其剩余部分以保持行结构完整
        const afterHeading = token.raw.slice(firstLine.length);
        if (afterHeading) {
          node.chunks.push(afterHeading);
        }
        continue;
      }
    }

    if (current) current.chunks.push(token.raw);
    else preambleChunks.push(token.raw);
  }

  const finalize = (node: InternalParsedNode): ParsedMarkdownNode => {
    const rawLines = node.chunks.join('').split('\n');
    const section = parseSectionLines(rawLines, opts);
    return {
      title: node.title,
      depth: node.depth,
      time: section.time,
      body: section.body,
      links: section.links,
      media: section.media,
      children: node.children.map(finalize),
    };
  };

  const outRoots = roots.map(finalize);

  const preambleText = preambleChunks.join('');
  if (trimBlankLines(preambleText)) {
    const pre = parseSectionLines(preambleText.split('\n'), opts);
    outRoots.unshift({
      title: '前言',
      depth: 1,
      time: pre.time,
      body: pre.body,
      links: pre.links,
      media: pre.media,
      children: [],
      isPreamble: true,
    });
    warnings.push('第一个标题之前的内容已保留为顶层节点「前言」');
  }

  return { nodes: outRoots, warnings };
}

/** 扫描一段 Markdown 中的媒体引用（含普通正文里独立成行的图片 / 本地音视频引用） */
export function collectMediaRefs(text: string): CollectedMediaRef[] {
  const parsed = parseMarkdown(text, { extractBodyMedia: true });
  const out: CollectedMediaRef[] = [];
  const stack: ParsedMarkdownNode[] = [];
  for (let i = parsed.nodes.length - 1; i >= 0; i--) {
    const n = parsed.nodes[i];
    if (n) stack.push(n);
  }
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const m of node.media) {
      out.push({
        nodeTitle: node.title || '未命名节点',
        kind: m.kind,
        caption: m.caption,
        dest: m.dest,
        raw: m.raw,
        inSection: m.inSection,
      });
    }
    for (let c = node.children.length - 1; c >= 0; c--) {
      const child = node.children[c];
      if (child) stack.push(child);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 导入构建：素材匹配、链接重映射                                         */
/* ------------------------------------------------------------------ */

function normalizeAssetLookup(
  assets: Record<string, Uint8Array>
): Map<string, Uint8Array> {
  const map = new Map<string, Uint8Array>();
  for (const key of Object.keys(assets)) {
    const val = assets[key];
    if (!val) continue;
    const norm = cleanEntryName(key);
    map.set(norm, val);
    map.set(baseName(norm).toLowerCase(), val);
  }
  return map;
}

function findInMediaFiles(
  mediaFiles: PrepareMarkdownImportOptions['mediaFiles'],
  name: string
): ImportMediaFileInput | null {
  if (!mediaFiles || !name) return null;
  const lower = name.toLowerCase();

  if (mediaFiles instanceof Map) {
    const direct = mediaFiles.get(lower) ?? mediaFiles.get(name);
    if (direct) return direct;
    for (const item of mediaFiles.values()) {
      if (item && item.name && item.name.toLowerCase() === lower) return item;
    }
    return null;
  }

  const record = mediaFiles as Record<string, ImportMediaFileInput>;
  if (hasOwn(record, lower) && record[lower]) return record[lower]!;
  if (hasOwn(record, name) && record[name]) return record[name]!;
  for (const key of Object.keys(record)) {
    const item = record[key];
    if (item && item.name && item.name.toLowerCase() === lower) return item;
  }
  return null;
}

function lookupMedia(
  ref: ParsedMediaRef,
  axisAssets: Map<string, Uint8Array>,
  mediaFiles: PrepareMarkdownImportOptions['mediaFiles']
): EmbeddedAssetPayload | null {
  const dest = String(ref.dest || '').trim();
  if (!dest || /^(https?:|data:|blob:)/i.test(dest)) return null;

  const clean = dest.split('#')[0]?.split('?')[0] ?? '';
  const decoded = decodeDestPath(clean);
  const keys: string[] = [];
  let name = '';

  if (/^file:/i.test(decoded)) {
    name = baseName(fromFileUrl(decoded));
    keys.push(name.toLowerCase());
  } else if (isAbsoluteLocalPath(decoded)) {
    name = baseName(decoded);
    keys.push(name.toLowerCase());
  } else {
    const rel = resolveRelativePath('', decoded.replace(/^\.\//, ''));
    keys.push(rel);
    keys.push(clean.replace(/^\.\//, ''));
    name = baseName(decoded);
    keys.push(name.toLowerCase());
  }

  for (const key of keys) {
    const hit = axisAssets.get(key);
    if (hit !== undefined) {
      const nm = name || baseName(key) || 'media';
      return { name: nm, bytes: hit, mime: guessMime(nm) };
    }
  }

  const picked = findInMediaFiles(mediaFiles, name);
  if (picked) {
    const nm = picked.name || name || 'media';
    return {
      name: nm,
      bytes: picked.bytes,
      mime: picked.mime || guessMime(nm),
    };
  }

  return null;
}

interface AxisImportRecord {
  pageId: string;
  axisId: string;
  title: string;
  path: string;
  assets: Map<string, Uint8Array>;
  anchors: Map<string, string>;
  preorder: Array<{ id: string; raw: ParsedMarkdownNode }>;
  rootIds: string[];
}

function resolveImportedLink(
  rawLink: ParsedRawLink,
  record: AxisImportRecord,
  selfId: string,
  axisByPath: Map<string, AxisImportRecord>
): { ok: true; link: LinkRef } | { ok: false; reason: string } {
  const dest = String(rawLink.dest || '').trim();
  const label = rawLink.label || '';
  if (!dest) {
    return { ok: false, reason: formatBrokenLinkReason({ kind: 'empty-target' }) };
  }
  if (dest.startsWith('#')) {
    const slug = decodeDestPath(dest.slice(1));
    const targetId = record.anchors.get(slug);
    if (!targetId) {
      return { ok: false, reason: formatBrokenLinkReason({ kind: 'missing-anchor', slug }) };
    }
    if (targetId === selfId) {
      return { ok: false, reason: formatBrokenLinkReason({ kind: 'self-link' }) };
    }
    return { ok: true, link: { type: 'node', target: targetId, label } };
  }
  if (/^file:/i.test(dest)) {
    return { ok: true, link: { type: 'file', target: fromFileUrl(dest), label } };
  }
  if (isAbsoluteLocalPath(dest)) {
    return { ok: true, link: { type: 'file', target: dest, label } };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(dest)) {
    return { ok: true, link: { type: 'web', target: dest, label } };
  }

  const hashAt = dest.indexOf('#');
  const pathPart = hashAt >= 0 ? dest.slice(0, hashAt) : dest;
  const anchorPart = hashAt >= 0 ? decodeDestPath(dest.slice(hashAt + 1)) : '';
  const decodedPath = decodeDestPath(pathPart);

  if (!isMarkdownName(decodedPath)) {
    return { ok: true, link: { type: 'file', target: decodedPath, label } };
  }

  const resolvedPath = resolveRelativePath(record.path, decodedPath);
  const targetAxis = axisByPath.get(resolvedPath);
  if (!targetAxis) {
    return {
      ok: false,
      reason: formatBrokenLinkReason({ kind: 'unimported-file', path: decodedPath }),
    };
  }
  if (!anchorPart) {
    return { ok: true, link: { type: 'axis', target: targetAxis.axisId, label } };
  }
  const tid = targetAxis.anchors.get(anchorPart);
  if (!tid) {
    return {
      ok: false,
      reason: formatBrokenLinkReason({ kind: 'missing-file-anchor', slug: anchorPart }),
    };
  }
  if (tid === selfId) {
    return { ok: false, reason: formatBrokenLinkReason({ kind: 'self-link' }) };
  }
  return { ok: true, link: { type: 'node', target: tid, label } };
}

/**
 * 将归档源（zip 识别结果或单/多 md 构造的源）转换为全新的 v4 节点/页面/素材结构。
 * 所有页面、时间轴、节点、素材均重新生成 ID，并完成跨文件/同文件锚点链接重映射。
 */
export function prepareMarkdownImport(
  source: MarkdownArchiveSource,
  opts?: PrepareMarkdownImportOptions
): PreparedMarkdownImport {
  const options = opts ?? {};
  const downgradeMedia =
    options.downgradeMedia === true || options.mediaStrategy === 'downgrade';
  const warnings: string[] = [...source.warnings];
  const assetMap: Record<string, Asset> = {};
  const embeddedAssets = new Map<string, EmbeddedAssetPayload>();
  const nodeMap: Record<string, TimelineNode> = {};
  const outPages: Page[] = [];
  const axisRecords: AxisImportRecord[] = [];
  const axisByPath = new Map<string, AxisImportRecord>();
  const stats: MarkdownImportStats = { pages: 0, axes: 0, nodes: 0, media: 0, links: 0 };

  // 第一遍：解析 Markdown、分配新 ID 与锚点
  for (const page of source.pages) {
    const pageId = uid('pg');
    const outPage: Page = {
      id: pageId,
      title: page.title || '未命名页面',
      axes: [],
      unfiled: [],
    };

    for (const axis of page.axes) {
      const axisId = uid('ax');
      const parsed = parseMarkdown(axis.text || '', {
        extractBodyMedia: Boolean(options.bodyMedia),
      });
      for (const w of parsed.warnings) warnings.push(w);

      const record: AxisImportRecord = {
        pageId,
        axisId,
        title: axis.title || '未命名时间轴',
        path: cleanEntryName(axis.path || `${axis.title || '未命名时间轴'}.md`),
        assets: normalizeAssetLookup(axis.assets || {}),
        anchors: new Map<string, string>(),
        preorder: [],
        rootIds: [],
      };

      const slugger = createSlugger();
      const idByRaw = new WeakMap<ParsedMarkdownNode, string>();

      // 显式栈先序分配 ID 与 slug
      const stack: ParsedMarkdownNode[] = [];
      for (let i = parsed.nodes.length - 1; i >= 0; i--) {
        const rn = parsed.nodes[i];
        if (rn) stack.push(rn);
      }
      while (stack.length > 0) {
        const raw = stack.pop()!;
        const id = uid('nd');
        idByRaw.set(raw, id);
        const slug = slugger.next(raw.title || '');
        record.anchors.set(slug, id);
        record.preorder.push({ id, raw });
        for (let c = raw.children.length - 1; c >= 0; c--) {
          const child = raw.children[c];
          if (child) stack.push(child);
        }
      }

      for (const { id, raw } of record.preorder) {
        const childIds: string[] = [];
        for (const child of raw.children) {
          const cid = idByRaw.get(child);
          if (cid) childIds.push(cid);
        }
        setOwn(nodeMap, id, {
          id,
          title: raw.title,
          body: raw.body,
          time: raw.time,
          color: '',
          media: [],
          links: [],
          children: childIds,
        });
      }

      for (const rootRaw of parsed.nodes) {
        const rid = idByRaw.get(rootRaw);
        if (rid) record.rootIds.push(rid);
      }

      axisRecords.push(record);
      axisByPath.set(record.path, record);
      outPage.axes.push({ id: axisId, title: record.title, nodes: record.rootIds });
      stats.axes++;
    }

    outPages.push(outPage);
    stats.pages++;
  }

  // 第二遍：媒体匹配/降级、链接重映射、正文清理
  for (const record of axisRecords) {
    for (const { id, raw: parsedNode } of record.preorder) {
      const node = nodeMap[id]!;
      let body = parsedNode.body;
      const removeSpans: Array<[number, number]> = [];
      const extraLines: string[] = [];

      for (const ref of parsedNode.media) {
        const found = downgradeMedia
          ? null
          : lookupMedia(ref, record.assets, options.mediaFiles);
        if (!found) {
          if (ref.inSection) extraLines.push(ref.raw);
          const desc =
            `「${ref.caption || ref.dest}」` +
            (ref.caption && ref.caption !== ref.dest ? `（${ref.dest}）` : '');
          if (downgradeMedia) {
            warnings.push(
              `节点「${parsedNode.title || '未命名节点'}」的媒体${desc}已按选择降级为普通正文`
            );
          } else {
            const why = /^(https?:|data:|blob:)/i.test(ref.dest)
              ? '远程媒体无法离线获取'
              : '目标文件未找到';
            warnings.push(
              `节点「${parsedNode.title || '未命名节点'}」的媒体${desc}${why}，已保留为正文`
            );
          }
          continue;
        }

        const aid = uid('as');
        const name = found.name || 'media';
        const mime = found.mime || guessMime(name);
        const fileExt = ext(name) || 'bin';
        setOwn(assetMap, aid, {
          name,
          mime,
          mode: 'embed',
          path: '',
          file: `assets/${aid}.${fileExt}`,
        });
        embeddedAssets.set(aid, { bytes: found.bytes, mime, name });
        node.media.push({ asset: aid, caption: ref.caption || '' });
        if (!ref.inSection && typeof ref.start === 'number' && typeof ref.end === 'number') {
          removeSpans.push([ref.start, ref.end]);
        }
        stats.media++;
      }

      if (removeSpans.length > 0) {
        removeSpans.sort((a, b) => b[0] - a[0]);
        for (const [spanStart, spanEnd] of removeSpans) {
          body = body.slice(0, spanStart) + body.slice(spanEnd);
        }
        body = body
          .replace(/\n{3,}/g, '\n\n')
          .split('\n')
          .map((l) => l.replace(/[ \t]+$/g, ''))
          .join('\n');
        body = trimBlankLines(body);
      }

      if (extraLines.length > 0) {
        const joined = extraLines.join('\n');
        body = body ? `${body}\n\n${joined}` : joined;
      }

      for (const rawLink of parsedNode.links) {
        const resolved = resolveImportedLink(rawLink, record, node.id, axisByPath);
        if (resolved.ok) {
          node.links.push(resolved.link);
          stats.links++;
        } else {
          const displayLabel = rawLink.label || rawLink.dest;
          warnings.push(
            `节点「${parsedNode.title || '未命名节点'}」的链接「${displayLabel}」${resolved.reason}，已降级为正文`
          );
          const annotation = formatBrokenLinkText(displayLabel, resolved.reason);
          body = body ? `${body}\n\n${annotation}` : annotation;
        }
      }

      node.body = body;
    }
  }

  stats.nodes = Object.keys(nodeMap).length;
  return {
    level: source.level,
    title: source.title,
    pages: outPages,
    nodes: nodeMap,
    assets: assetMap,
    embeddedAssets,
    warnings,
    stats,
  };
}

/** 由 `prepareMarkdownImport` 的结果构造完整的 v4 `Project` 对象 */
export function toProjectFromMarkdownImport(
  imported: PreparedMarkdownImport,
  title?: string
): Project {
  const now = new Date().toISOString();
  const pages = structuredClone(imported.pages);
  return {
    format: FORMAT,
    version: VERSION,
    meta: {
      title: title || imported.title || '未命名项目',
      createdAt: now,
      updatedAt: now,
    },
    viewState: {
      view: 'vertical',
      activePage: pages[0]?.id ?? '',
      connector: DEFAULT_CONNECTOR,
      collapsed: {},
    },
    assets: structuredClone(imported.assets),
    pages,
    nodes: structuredClone(imported.nodes),
  };
}

function defaultUndoLabel(level: MarkdownArchiveLevel): string {
  if (level === 'project') return '导入 Markdown 项目';
  if (level === 'page') return '导入 Markdown 页面';
  return '导入 Markdown 时间轴';
}

/**
 * 将解析后的 Markdown 导入结果应用到 `TimelineStore`：
 * - `mode: 'replace'`：替换打开为未保存项目（`store.load(project, { unsaved: true })`）
 * - `mode: 'append'`：追加到指定页或新建页；若 `store.isInitialBlank()` 为真则直接替换初始空白页；
 *   全程运行于 `store.batch(...)` 中，实现 `Ctrl+Z` 一步撤销。
 */
export function applyMarkdownImportToStore(
  store: TimelineStore,
  imported: PreparedMarkdownImport,
  opts?: ApplyMarkdownImportOptions
): ApplyMarkdownImportResult {
  const mode = opts?.mode ?? 'append';
  const clonedPages = structuredClone(imported.pages);
  const clonedAssets = structuredClone(imported.assets);
  const clonedNodes = structuredClone(imported.nodes);

  const addedPages: string[] = [];
  const addedAxes: string[] = [];
  const addedNodes: string[] = Object.keys(clonedNodes);

  for (const page of clonedPages) {
    for (const axis of page.axes) {
      addedAxes.push(axis.id);
    }
  }

  if (mode === 'replace') {
    const project = toProjectFromMarkdownImport(imported, opts?.projectTitle);
    const loadWarnings = store.load(project, { unsaved: true });
    for (const p of project.pages) addedPages.push(p.id);
    return {
      addedPages,
      addedAxes,
      addedNodes,
      embeddedAssets: new Map(imported.embeddedAssets),
      warnings: [...imported.warnings, ...loadWarnings],
    };
  }

  const label = opts?.undoLabel || defaultUndoLabel(imported.level);
  const wasInitialBlank = store.isInitialBlank();
  const createNewPage =
    opts?.createNewPage === true ||
    (opts?.createNewPage === undefined && imported.level !== 'axis');
  let focusPageId: string | null = null;

  store.batch(label, () => {
    store.commit(label, (draft) => {
      for (const aid of Object.keys(clonedAssets)) {
        setOwn(draft.assets, aid, clonedAssets[aid]!);
      }
      for (const nid of Object.keys(clonedNodes)) {
        setOwn(draft.nodes, nid, clonedNodes[nid]!);
      }

      if (wasInitialBlank) {
        if (imported.level === 'axis' && clonedPages.length === 1) {
          const blankPage = draft.pages[0]!;
          const impPage = clonedPages[0]!;
          if (createNewPage || opts?.newPageTitle) {
            blankPage.title = opts?.newPageTitle || impPage.title || blankPage.title;
          }
          blankPage.axes = impPage.axes;
          blankPage.unfiled = [];
          addedPages.push(blankPage.id);
          focusPageId = blankPage.id;
        } else {
          if (clonedPages.length === 1 && opts?.newPageTitle) {
            clonedPages[0]!.title = opts.newPageTitle;
          }
          draft.pages = clonedPages;
          for (const p of clonedPages) addedPages.push(p.id);
          focusPageId = clonedPages[0]?.id ?? null;
        }
        return;
      }

      if (!createNewPage && clonedPages.length === 1) {
        const targetId = opts?.targetPageId || store.activePage().id;
        const targetPage =
          draft.pages.find((p) => p.id === targetId) ??
          draft.pages.find((p) => p.id === store.activePage().id) ??
          draft.pages[0];
        if (targetPage) {
          const importedAxes: Axis[] = clonedPages[0]!.axes;
          targetPage.axes.push(...importedAxes);
          focusPageId = targetPage.id;
          return;
        }
      }

      if (clonedPages.length === 1 && opts?.newPageTitle) {
        clonedPages[0]!.title = opts.newPageTitle;
      }
      draft.pages.push(...clonedPages);
      for (const p of clonedPages) addedPages.push(p.id);
      focusPageId = clonedPages[0]?.id ?? null;
    });
  });

  if (focusPageId) {
    store.setActivePage(focusPageId);
  }

  return {
    addedPages,
    addedAxes,
    addedNodes,
    embeddedAssets: new Map(imported.embeddedAssets),
    warnings: [...imported.warnings],
  };
}
