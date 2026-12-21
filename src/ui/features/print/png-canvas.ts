import {
  DEFAULT_FONT_STACK,
  DEFAULT_TYPOGRAPHY,
  branchColor,
  computePrintTypographyPt,
  defaultTypography,
  describeLink,
  hasOwn,
  mediaKind,
  safeFileName,
  type Asset,
  type LinkRef,
  type TimelineStore,
  type TypographyRole,
  type TypographyRolesMap,
} from '../../../core/index.ts';
import type { AssetRuntimeProvider } from '../../types.ts';

export type PrintScope =
  | { mode: 'page'; pageId?: string }
  | { mode: 'axes'; pageId?: string; axisIds: string[] }
  | { mode: 'subtree'; pageId?: string; nodeId: string };

export interface ExportOutlinePngOptions {
  store: TimelineStore;
  assets: AssetRuntimeProvider;
  scope: PrintScope;
  getTypography?: () => TypographyRolesMap;
  getFontFamilyForRole?: (role: TypographyRole) => string;
  scale?: number;
}

export interface ExportOutlinePngResult {
  blob: Blob;
  bytes: Uint8Array;
  width: number;
  height: number;
  scale: number;
  fileName: string;
}

interface ResolvedTypography {
  docTitleFont: string;
  docTitleSize: number;
  docTitleLineHeight: number;
  axisTitleFont: string;
  axisTitleSize: number;
  axisTitleLineHeight: number;
  nodeTitleFont: string;
  nodeTitleSize: number;
  nodeTitleLineHeight: number;
  bodyFont: string;
  bodySize: number;
  bodyLineHeight: number;
  timeFont: string;
  timeSize: number;
  timeLineHeight: number;
  metaFont: string;
  metaSize: number;
  smallFont: string;
  smallSize: number;
  captionFont: string;
  captionSize: number;
}

interface LoadedImageAsset {
  drawable: CanvasImageSource;
  width: number;
  height: number;
  bitmap?: ImageBitmap;
}

interface DrawVerticalLineCmd {
  kind: 'vline';
  x: number;
  y1: number;
  y2: number;
  color: string;
  width: number;
}

interface DrawHLineCmd {
  kind: 'hline';
  x1: number;
  x2: number;
  y: number;
  color: string;
  width: number;
}

interface DrawDotCmd {
  kind: 'dot';
  cx: number;
  cy: number;
  radius: number;
  color: string;
}

interface DrawTextLinesCmd {
  kind: 'text';
  x: number;
  y: number;
  lines: string[];
  font: string;
  color: string;
  lineHeightPx: number;
}

interface DrawPillCmd {
  kind: 'pill';
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  font: string;
  textColor: string;
  borderColor: string;
  fillColor?: string;
  padX: number;
  padY: number;
}

interface DrawImageCmd {
  kind: 'image';
  x: number;
  y: number;
  width: number;
  height: number;
  drawable: CanvasImageSource;
}

interface DrawMissingBoxCmd {
  kind: 'missing';
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
  font: string;
  lineHeightPx: number;
}

type DrawCmd =
  | DrawVerticalLineCmd
  | DrawHLineCmd
  | DrawDotCmd
  | DrawTextLinesCmd
  | DrawPillCmd
  | DrawImageCmd
  | DrawMissingBoxCmd;

const LOGICAL_WIDTH = 856;
const MARGIN_X = 48;
const MARGIN_Y = 48;
const CONTENT_WIDTH = LOGICAL_WIDTH - MARGIN_X * 2;
const INDENT_STEP = 24;
const MAX_INDENT_DEPTH = 14;
const DOT_RADIUS = 4.5;
const DOT_OFFSET_X = 8;
const TEXT_OFFSET_X = 22;
const RAIL_WIDTH = 2;

const THUMB_MAX_W = 196;
const THUMB_MAX_H = 136;
const THUMB_GAP = 12;
const MISSING_BOX_W = 196;
const MISSING_BOX_H = 96;

const MAX_SIDE = 16000;
const MAX_PIXELS = 60_000_000;
const DEFAULT_SCALE = 2;
const MIN_SCALE = 0.5;

const LINK_TYPE_LABEL: Readonly<Record<LinkRef['type'], string>> = {
  web: '网页',
  node: '节点',
  axis: '时间轴',
  file: '本地文件',
};

function toBlobPart(bytes: Uint8Array): BlobPart {
  if (bytes.buffer instanceof ArrayBuffer) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  return bytes.slice();
}

async function waitForFontsReady(): Promise<void> {
  try {
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      await document.fonts.ready;
    }
  } catch {
    // 字体加载状态异常时不阻塞导出
  }
}

function readCssVar(name: string): string {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
    return '';
  }
  try {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  } catch {
    return '';
  }
}

function parsePositiveNumber(raw: string, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function resolveFontFamily(
  role: TypographyRole,
  getFontFamilyForRole?: (role: TypographyRole) => string
): string {
  if (getFontFamilyForRole) {
    const family = getFontFamilyForRole(role).trim();
    if (family) return family;
  }
  const fromVar = readCssVar(`--${role}-font`) || readCssVar(`--typo-${role}-font`);
  if (fromVar) return fromVar;
  return DEFAULT_FONT_STACK;
}

function resolveEffectiveTypography(opts: ExportOutlinePngOptions): ResolvedTypography {
  let roles: TypographyRolesMap;
  if (opts.getTypography) {
    roles = opts.getTypography();
  } else {
    roles = defaultTypography();
    const roleNames: readonly TypographyRole[] = ['ui', 'title', 'body', 'time'];
    for (const role of roleNames) {
      const def = DEFAULT_TYPOGRAPHY[role];
      roles[role] = {
        fontId: '',
        size: parsePositiveNumber(readCssVar(`--${role}-size`), def.size),
        weight: Math.round(parsePositiveNumber(readCssVar(`--${role}-weight`), def.weight)),
        lineHeight: parsePositiveNumber(readCssVar(`--${role}-line`), def.lineHeight),
      };
    }
  }

  const pt = computePrintTypographyPt(roles);
  const ptToPx = (ptValue: string): number => Number.parseFloat(ptValue) * (96 / 72);

  const titleFamily = resolveFontFamily('title', opts.getFontFamilyForRole);
  const bodyFamily = resolveFontFamily('body', opts.getFontFamilyForRole);
  const timeFamily = resolveFontFamily('time', opts.getFontFamilyForRole);

  const nodeTitleSize = ptToPx(pt.title);
  const docTitleSize = nodeTitleSize * 1.73913;
  const axisTitleSize = nodeTitleSize * 1.130435;
  const bodySize = ptToPx(pt.body);
  const timeSize = ptToPx(pt.time);

  const docTitleWeight = Math.max(pt.titleWeight, 700);
  const metaSize = 13.33;
  const smallSize = 12.67;
  const captionSize = 12;

  return {
    docTitleFont: `${docTitleWeight} ${docTitleSize.toFixed(2)}px ${titleFamily}`,
    docTitleSize,
    docTitleLineHeight: pt.titleLineHeight,
    axisTitleFont: `${docTitleWeight} ${axisTitleSize.toFixed(2)}px ${titleFamily}`,
    axisTitleSize,
    axisTitleLineHeight: pt.titleLineHeight,
    nodeTitleFont: `${pt.titleWeight} ${nodeTitleSize.toFixed(2)}px ${titleFamily}`,
    nodeTitleSize,
    nodeTitleLineHeight: pt.titleLineHeight,
    bodyFont: `${pt.bodyWeight} ${bodySize.toFixed(2)}px ${bodyFamily}`,
    bodySize,
    bodyLineHeight: pt.bodyLineHeight,
    timeFont: `${pt.timeWeight} ${timeSize.toFixed(2)}px ${timeFamily}`,
    timeSize,
    timeLineHeight: pt.timeLineHeight,
    metaFont: `400 ${metaSize}px ${bodyFamily}`,
    metaSize,
    smallFont: `400 ${smallSize}px ${bodyFamily}`,
    smallSize,
    captionFont: `400 ${captionSize}px ${bodyFamily}`,
    captionSize,
  };
}

/**
 * 统计分支继承颜色：沿父链向上找最近带有显式 color 的祖先，若均无则取其顶层节点在轴中的位置色。
 */
export function resolveInheritedNodeColor(store: TimelineStore, nodeId: string): string {
  let cur: string | null = nodeId;
  let rootCandidate: string = nodeId;
  let guard = 0;
  while (cur && guard++ < 200) {
    const node = store.findNode(cur);
    if (!node) break;
    if (node.color) return node.color;
    const loc = store.locate(cur);
    if (!loc) break;
    rootCandidate = cur;
    if (loc.parentId === null) {
      if (loc.axisId) {
        const found = store.findAxis(loc.axisId);
        if (found) {
          const idx = found.axis.nodes.indexOf(rootCandidate);
          if (idx >= 0) return branchColor(idx);
        }
      }
      return branchColor(0);
    }
    cur = loc.parentId;
  }
  return branchColor(0);
}

function collectImageAssetIds(store: TimelineStore, scope: PrintScope): string[] {
  const imageIds = new Set<string>();
  const visitedNodes = new Set<string>();

  const walkNode = (nodeId: string): void => {
    if (visitedNodes.has(nodeId)) return;
    visitedNodes.add(nodeId);
    const node = store.findNode(nodeId);
    if (!node) return;
    for (const ref of node.media) {
      const asset = hasOwn(store.project.assets, ref.asset)
        ? store.project.assets[ref.asset]
        : undefined;
      if (asset && mediaKind(asset.mime) === 'image') {
        imageIds.add(ref.asset);
      }
    }
    for (const cid of node.children) {
      walkNode(cid);
    }
  };

  if (scope.mode === 'subtree') {
    walkNode(scope.nodeId);
  } else {
    const page = store.findPage(scope.pageId) ?? store.activePage();
    const axes =
      scope.mode === 'axes'
        ? page.axes.filter((axis) => scope.axisIds.includes(axis.id))
        : page.axes;
    for (const axis of axes) {
      for (const nid of axis.nodes) {
        walkNode(nid);
      }
    }
  }

  return Array.from(imageIds);
}

function loadHtmlImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    let settled = false;
    const done = (value: HTMLImageElement | null): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        done(img);
      } else {
        done(null);
      }
    };
    img.onerror = () => done(null);
    img.src = src;
    if (img.complete) {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        done(img);
      } else {
        done(null);
      }
    }
  });
}

async function decodeImageAsset(
  asset: Asset | undefined,
  bytes: Uint8Array | null,
  url: string | null,
  tempUrls: string[]
): Promise<LoadedImageAsset | null> {
  try {
    if (bytes && bytes.length > 0) {
      const mime = asset?.mime || 'image/png';
      const blob = new Blob([toBlobPart(bytes)], { type: mime });
      if (typeof createImageBitmap === 'function') {
        try {
          const bitmap = await createImageBitmap(blob);
          if (bitmap.width > 0 && bitmap.height > 0) {
            return {
              drawable: bitmap,
              width: bitmap.width,
              height: bitmap.height,
              bitmap,
            };
          }
          bitmap.close();
        } catch {
          // 例如 SVG 等格式在部分浏览器不支持 createImageBitmap，降级为 HTMLImageElement
        }
      }
      const tempUrl = URL.createObjectURL(blob);
      tempUrls.push(tempUrl);
      const img = await loadHtmlImage(tempUrl);
      if (img) {
        return {
          drawable: img,
          width: img.naturalWidth,
          height: img.naturalHeight,
        };
      }
    }

    if (url) {
      const img = await loadHtmlImage(url);
      if (img) {
        return {
          drawable: img,
          width: img.naturalWidth,
          height: img.naturalHeight,
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function preloadImages(
  store: TimelineStore,
  assets: AssetRuntimeProvider,
  scope: PrintScope
): Promise<{ map: Map<string, LoadedImageAsset | null>; cleanup: () => void }> {
  const ids = collectImageAssetIds(store, scope);
  const map = new Map<string, LoadedImageAsset | null>();
  const bitmaps: ImageBitmap[] = [];
  const tempUrls: string[] = [];

  await Promise.all(
    ids.map(async (id) => {
      const asset = hasOwn(store.project.assets, id) ? store.project.assets[id] : undefined;
      const bytes = assets.bytesOf(id);
      const url = assets.urlOf(id);
      if (!bytes && !url) {
        map.set(id, null);
        return;
      }
      const loaded = await decodeImageAsset(asset, bytes, url, tempUrls);
      if (loaded?.bitmap) {
        bitmaps.push(loaded.bitmap);
      }
      map.set(id, loaded);
    })
  );

  const cleanup = (): void => {
    for (const bmp of bitmaps) {
      try {
        bmp.close();
      } catch {
        // 忽略关闭异常
      }
    }
    for (const u of tempUrls) {
      try {
        URL.revokeObjectURL(u);
      } catch {
        // 忽略释放异常
      }
    }
  };

  return { map, cleanup };
}

function tokenizeLineForWrap(line: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === ' ' || ch === '\t') {
      let j = i + 1;
      while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j++;
      tokens.push(line.slice(i, j));
      i = j;
      continue;
    }
    // 连续 ASCII 单词/数字/标点保持整体换行，避免英文单词被强行从中间劈断
    if (/^[\x21-\x7e]$/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /^[\x21-\x7e]$/.test(line[j]!)) j++;
      tokens.push(line.slice(i, j));
      i = j;
      continue;
    }
    // 处理 Unicode 代理对（如 emoji）
    const cp = line.codePointAt(i);
    const step = cp !== undefined && cp > 0xffff ? 2 : 1;
    tokens.push(line.slice(i, i + step));
    i += step;
  }
  return tokens;
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  font: string
): string[] {
  ctx.font = font;
  const paragraphs = String(text ?? '').split(/\r?\n/);
  const result: string[] = [];
  const safeMax = Math.max(40, maxWidth);

  for (const para of paragraphs) {
    if (para.length === 0) {
      result.push('');
      continue;
    }
    const tokens = tokenizeLineForWrap(para);
    let current = '';

    for (const token of tokens) {
      const isWhitespace = /^[ \t]+$/.test(token);
      if (!current && isWhitespace) {
        continue;
      }
      const candidate = current + token;
      if (ctx.measureText(candidate).width <= safeMax) {
        current = candidate;
        continue;
      }

      if (current) {
        result.push(current.replace(/[ \t]+$/, ''));
        current = '';
      }
      if (isWhitespace) {
        continue;
      }
      if (ctx.measureText(token).width <= safeMax) {
        current = token;
        continue;
      }

      // 超长英文单词 / URL 降级为逐字符断行
      let charBuf = '';
      for (const ch of Array.from(token)) {
        const nextBuf = charBuf + ch;
        if (charBuf && ctx.measureText(nextBuf).width > safeMax) {
          result.push(charBuf);
          charBuf = ch;
        } else {
          charBuf = nextBuf;
        }
      }
      current = charBuf;
    }

    if (current || result.length === 0) {
      result.push(current.replace(/[ \t]+$/, ''));
    }
  }

  return result;
}

function measureLineWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  font: string
): number {
  ctx.font = font;
  return ctx.measureText(text).width;
}

interface LayoutResult {
  logicalWidth: number;
  logicalHeight: number;
  vlines: DrawVerticalLineCmd[];
  bgCmds: DrawCmd[];
  fgCmds: DrawCmd[];
}

function layoutOutline(
  measureCtx: CanvasRenderingContext2D,
  store: TimelineStore,
  assets: AssetRuntimeProvider,
  images: Map<string, LoadedImageAsset | null>,
  typo: ResolvedTypography,
  scope: PrintScope
): LayoutResult {
  const vlines: DrawVerticalLineCmd[] = [];
  const bgCmds: DrawCmd[] = [];
  const fgCmds: DrawCmd[] = [];

  const docTitleLinePx = Math.ceil(typo.docTitleSize * typo.docTitleLineHeight);
  const axisTitleLinePx = Math.ceil(typo.axisTitleSize * typo.axisTitleLineHeight);
  const nodeTitleLinePx = Math.ceil(typo.nodeTitleSize * typo.nodeTitleLineHeight);
  const bodyLinePx = Math.ceil(typo.bodySize * typo.bodyLineHeight);
  const timeLinePx = Math.ceil(typo.timeSize * typo.timeLineHeight);
  const metaLinePx = Math.ceil(typo.metaSize * 1.45);
  const smallLinePx = Math.ceil(typo.smallSize * 1.5);
  const captionLinePx = Math.ceil(typo.captionSize * 1.4);

  let y = MARGIN_Y;

  const page = store.findPage(scope.pageId) ?? store.activePage();
  const axes =
    scope.mode === 'axes'
      ? page.axes.filter((axis) => scope.axisIds.includes(axis.id))
      : page.axes;

  // 页眉：项目名与页面名
  const projectTitle = store.project.meta.title || '未命名项目';
  const docTitleLines = wrapText(measureCtx, projectTitle, CONTENT_WIDTH, typo.docTitleFont);
  fgCmds.push({
    kind: 'text',
    x: MARGIN_X,
    y,
    lines: docTitleLines,
    font: typo.docTitleFont,
    color: '#2b2b2b',
    lineHeightPx: docTitleLinePx,
  });
  y += docTitleLines.length * docTitleLinePx + 6;

  const metaText =
    scope.mode === 'axes'
      ? `${page.title || '未命名页面'} · 已选 ${axes.length} 条时间轴`
      : page.title || '未命名页面';
  const metaLines = wrapText(measureCtx, metaText, CONTENT_WIDTH, typo.metaFont);
  fgCmds.push({
    kind: 'text',
    x: MARGIN_X,
    y,
    lines: metaLines,
    font: typo.metaFont,
    color: '#6a6a6a',
    lineHeightPx: metaLinePx,
  });
  y += metaLines.length * metaLinePx + 14;

  bgCmds.push({
    kind: 'hline',
    x1: MARGIN_X,
    x2: LOGICAL_WIDTH - MARGIN_X,
    y,
    color: '#e2e2e2',
    width: 1,
  });
  y += 22;

  const visitedNodes = new Set<string>();

  const layoutNode = (
    nodeId: string,
    depth: number,
    inheritedColor: string
  ): { dotCenterY: number } | null => {
    if (visitedNodes.has(nodeId)) return null;
    const node = store.findNode(nodeId);
    if (!node) return null;
    visitedNodes.add(nodeId);

    const color = node.color || inheritedColor;
    const indentDepth = Math.min(depth, MAX_INDENT_DEPTH);
    const baseX = MARGIN_X + indentDepth * INDENT_STEP;
    const contentX = baseX + TEXT_OFFSET_X;
    const contentW = Math.max(180, LOGICAL_WIDTH - MARGIN_X - contentX);

    const dotCenterX = baseX + DOT_OFFSET_X;
    const dotCenterY = y + nodeTitleLinePx * 0.5;
    bgCmds.push({
      kind: 'dot',
      cx: dotCenterX,
      cy: dotCenterY,
      radius: DOT_RADIUS,
      color,
    });

    // 标题与时刻
    const titleText = node.title || '未命名节点';
    const titleLines = wrapText(measureCtx, titleText, contentW, typo.nodeTitleFont);
    fgCmds.push({
      kind: 'text',
      x: contentX,
      y,
      lines: titleLines,
      font: typo.nodeTitleFont,
      color: '#2b2b2b',
      lineHeightPx: nodeTitleLinePx,
    });

    const titleBottomY = y + titleLines.length * nodeTitleLinePx;
    const timeText = node.time.trim();
    if (timeText) {
      const padX = 7;
      const padY = 2;
      const timeTextW = measureLineWidth(measureCtx, timeText, typo.timeFont);
      const pillW = Math.min(contentW, Math.ceil(timeTextW + padX * 2));
      const pillH = Math.ceil(typo.timeSize * typo.timeLineHeight) + padY * 2;
      const lastLineText = titleLines[titleLines.length - 1] ?? '';
      const lastLineW = measureLineWidth(measureCtx, lastLineText, typo.nodeTitleFont);
      const gap = 10;

      if (lastLineW + gap + pillW <= contentW) {
        const lastRowY = y + (titleLines.length - 1) * nodeTitleLinePx;
        const pillY = lastRowY + Math.max(0, (nodeTitleLinePx - pillH) * 0.5);
        fgCmds.push({
          kind: 'pill',
          x: contentX + lastLineW + gap,
          y: pillY,
          width: pillW,
          height: pillH,
          text: timeText,
          font: typo.timeFont,
          textColor: '#6a6a6a',
          borderColor: '#e2e2e2',
          padX,
          padY,
        });
        y = Math.max(titleBottomY, pillY + pillH);
      } else {
        const pillY = titleBottomY + 4;
        fgCmds.push({
          kind: 'pill',
          x: contentX,
          y: pillY,
          width: pillW,
          height: pillH,
          text: timeText,
          font: typo.timeFont,
          textColor: '#6a6a6a',
          borderColor: '#e2e2e2',
          padX,
          padY,
        });
        y = pillY + pillH;
      }
    } else {
      y = titleBottomY;
    }

    // 正文
    if (node.body) {
      y += 4;
      const bodyLines = wrapText(measureCtx, node.body, contentW, typo.bodyFont);
      fgCmds.push({
        kind: 'text',
        x: contentX,
        y,
        lines: bodyLines,
        font: typo.bodyFont,
        color: '#3f3f3f',
        lineHeightPx: bodyLinePx,
      });
      y += bodyLines.length * bodyLinePx;
    }

    // 媒体：图片保持宽高比缩略或虚线占位框；音视频条目
    if (node.media.length > 0) {
      interface CardItem {
        width: number;
        boxHeight: number;
        captionLines: string[];
        totalHeight: number;
        draw: (x: number, topY: number) => void;
      }

      const visualCards: CardItem[] = [];
      const avLines: Array<{ text: string; isVideo: boolean }> = [];

      for (const ref of node.media) {
        const asset = hasOwn(store.project.assets, ref.asset)
          ? store.project.assets[ref.asset]
          : undefined;
        const kind = asset ? mediaKind(asset.mime) : 'other';

        if (kind === 'image') {
          const loaded = images.get(ref.asset) ?? null;
          if (loaded) {
            const fitScale =
              loaded.width > THUMB_MAX_W || loaded.height > THUMB_MAX_H
                ? Math.min(THUMB_MAX_W / loaded.width, THUMB_MAX_H / loaded.height)
                : Math.min(THUMB_MAX_W / loaded.width, THUMB_MAX_H / loaded.height, 1);
            const drawW = Math.max(24, Math.round(loaded.width * fitScale));
            const drawH = Math.max(24, Math.round(loaded.height * fitScale));
            const captionLines = ref.caption
              ? wrapText(measureCtx, ref.caption, drawW, typo.captionFont)
              : [];
            const capH = captionLines.length > 0 ? 4 + captionLines.length * captionLinePx : 0;
            visualCards.push({
              width: drawW,
              boxHeight: drawH,
              captionLines,
              totalHeight: drawH + capH,
              draw: (cardX, cardY) => {
                fgCmds.push({
                  kind: 'image',
                  x: cardX,
                  y: cardY,
                  width: drawW,
                  height: drawH,
                  drawable: loaded.drawable,
                });
                if (captionLines.length > 0) {
                  fgCmds.push({
                    kind: 'text',
                    x: cardX,
                    y: cardY + drawH + 4,
                    lines: captionLines,
                    font: typo.captionFont,
                    color: '#6a6a6a',
                    lineHeightPx: captionLinePx,
                  });
                }
              },
            });
          } else {
            const boxW = Math.min(MISSING_BOX_W, contentW);
            const boxH = MISSING_BOX_H;
            const labelText = `素材未关联：${asset?.name || ref.asset}`;
            const missingLines = wrapText(measureCtx, labelText, boxW - 16, typo.captionFont);
            const captionLines = ref.caption
              ? wrapText(measureCtx, ref.caption, boxW, typo.captionFont)
              : [];
            const capH = captionLines.length > 0 ? 4 + captionLines.length * captionLinePx : 0;
            visualCards.push({
              width: boxW,
              boxHeight: boxH,
              captionLines,
              totalHeight: boxH + capH,
              draw: (cardX, cardY) => {
                fgCmds.push({
                  kind: 'missing',
                  x: cardX,
                  y: cardY,
                  width: boxW,
                  height: boxH,
                  lines: missingLines,
                  font: typo.captionFont,
                  lineHeightPx: captionLinePx,
                });
                if (captionLines.length > 0) {
                  fgCmds.push({
                    kind: 'text',
                    x: cardX,
                    y: cardY + boxH + 4,
                    lines: captionLines,
                    font: typo.captionFont,
                    color: '#6a6a6a',
                    lineHeightPx: captionLinePx,
                  });
                }
              },
            });
          }
        } else {
          const icon = kind === 'video' ? '▶ 视频' : kind === 'audio' ? '♪ 音频' : '▢ 素材';
          const linked = Boolean(assets.urlOf(ref.asset) || assets.bytesOf(ref.asset));
          const status = linked ? '' : '（未关联）';
          const cap = ref.caption ? ` — ${ref.caption}` : '';
          avLines.push({
            text: `${icon}：${asset ? asset.name : ref.asset}${status}${cap}`,
            isVideo: kind === 'video',
          });
        }
      }

      if (visualCards.length > 0) {
        y += 8;
        let rowX = contentX;
        let rowMaxH = 0;
        for (const card of visualCards) {
          if (rowX > contentX && rowX + card.width > contentX + contentW) {
            y += rowMaxH + THUMB_GAP;
            rowX = contentX;
            rowMaxH = 0;
          }
          card.draw(rowX, y);
          rowX += card.width + THUMB_GAP;
          rowMaxH = Math.max(rowMaxH, card.totalHeight);
        }
        y += rowMaxH;
      }

      if (avLines.length > 0) {
        y += 6;
        for (const item of avLines) {
          const lines = wrapText(measureCtx, item.text, contentW - 16, typo.smallFont);
          const itemH = lines.length * smallLinePx + 8;
          bgCmds.push({
            kind: 'pill',
            x: contentX,
            y,
            width: contentW,
            height: itemH,
            text: '',
            font: typo.smallFont,
            textColor: '#555555',
            borderColor: '#e2e2e2',
            fillColor: item.isVideo ? '#f5f6f8' : '#fafafa',
            padX: 8,
            padY: 4,
          });
          fgCmds.push({
            kind: 'text',
            x: contentX + 8,
            y: y + 4,
            lines,
            font: typo.smallFont,
            color: '#4a4a4a',
            lineHeightPx: smallLinePx,
          });
          y += itemH + 4;
        }
        y -= 4;
      }
    }

    // 链接条目
    if (node.links.length > 0) {
      y += 6;
      for (const link of node.links) {
        const text = `• ${link.label || describeLink(store.content, link)}（${LINK_TYPE_LABEL[link.type]}）`;
        const lines = wrapText(measureCtx, text, contentW, typo.smallFont);
        fgCmds.push({
          kind: 'text',
          x: contentX,
          y,
          lines,
          font: typo.smallFont,
          color: '#6a6a6a',
          lineHeightPx: smallLinePx,
        });
        y += lines.length * smallLinePx + 2;
      }
    }

    y += 12;

    // 子节点及左侧 2px 分支色竖线
    if (node.children.length > 0) {
      const childrenStartY = y;
      let firstDotY: number | null = null;
      let lastDotY: number | null = null;

      for (const cid of node.children) {
        const childPos = layoutNode(cid, depth + 1, color);
        if (childPos) {
          if (firstDotY === null) firstDotY = childPos.dotCenterY;
          lastDotY = childPos.dotCenterY;
        }
      }

      if (firstDotY !== null && lastDotY !== null) {
        const childIndent = Math.min(depth + 1, MAX_INDENT_DEPTH);
        const childRailX = MARGIN_X + childIndent * INDENT_STEP + DOT_OFFSET_X;
        vlines.push({
          kind: 'vline',
          x: childRailX,
          y1: Math.min(childrenStartY, firstDotY),
          y2: Math.max(lastDotY, y - 10),
          color,
          width: RAIL_WIDTH,
        });
      }
    }

    return { dotCenterY };
  };

  if (scope.mode === 'subtree') {
    const rootNode = store.findNode(scope.nodeId);
    if (!rootNode) {
      const emptyLines = wrapText(measureCtx, '（选中的节点已不存在）', CONTENT_WIDTH, typo.metaFont);
      fgCmds.push({
        kind: 'text',
        x: MARGIN_X,
        y,
        lines: emptyLines,
        font: typo.metaFont,
        color: '#9c9c9c',
        lineHeightPx: metaLinePx,
      });
      y += emptyLines.length * metaLinePx + 12;
    } else {
      const rootColor = rootNode.color || resolveInheritedNodeColor(store, scope.nodeId);
      layoutNode(scope.nodeId, 0, rootColor);
    }
  } else if (axes.length === 0) {
    const emptyLines = wrapText(measureCtx, '（没有可导出的时间轴）', CONTENT_WIDTH, typo.metaFont);
    fgCmds.push({
      kind: 'text',
      x: MARGIN_X,
      y,
      lines: emptyLines,
      font: typo.metaFont,
      color: '#9c9c9c',
      lineHeightPx: metaLinePx,
    });
    y += emptyLines.length * metaLinePx + 12;
  } else {
    for (const axis of axes) {
      const axisTitle = axis.title || '未命名时间轴';
      const axisLines = wrapText(measureCtx, axisTitle, CONTENT_WIDTH, typo.axisTitleFont);
      fgCmds.push({
        kind: 'text',
        x: MARGIN_X,
        y,
        lines: axisLines,
        font: typo.axisTitleFont,
        color: '#2b2b2b',
        lineHeightPx: axisTitleLinePx,
      });
      y += axisLines.length * axisTitleLinePx + 10;

      if (axis.nodes.length === 0) {
        const emptyLines = wrapText(measureCtx, '（这条时间轴还没有节点）', CONTENT_WIDTH, typo.metaFont);
        fgCmds.push({
          kind: 'text',
          x: MARGIN_X,
          y,
          lines: emptyLines,
          font: typo.metaFont,
          color: '#9c9c9c',
          lineHeightPx: metaLinePx,
        });
        y += emptyLines.length * metaLinePx + 18;
      } else {
        for (let i = 0; i < axis.nodes.length; i++) {
          layoutNode(axis.nodes[i]!, 0, branchColor(i));
        }
        y += 14;
      }
    }
  }

  const logicalHeight = Math.max(240, Math.ceil(y + MARGIN_Y - 12));
  return {
    logicalWidth: LOGICAL_WIDTH,
    logicalHeight,
    vlines,
    bgCmds,
    fgCmds,
  };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function paintCommand(ctx: CanvasRenderingContext2D, cmd: DrawCmd): void {
  switch (cmd.kind) {
    case 'vline': {
      ctx.save();
      ctx.strokeStyle = cmd.color;
      ctx.lineWidth = cmd.width;
      ctx.beginPath();
      ctx.moveTo(cmd.x, cmd.y1);
      ctx.lineTo(cmd.x, cmd.y2);
      ctx.stroke();
      ctx.restore();
      break;
    }
    case 'hline': {
      ctx.save();
      ctx.strokeStyle = cmd.color;
      ctx.lineWidth = cmd.width;
      ctx.beginPath();
      ctx.moveTo(cmd.x1, cmd.y);
      ctx.lineTo(cmd.x2, cmd.y);
      ctx.stroke();
      ctx.restore();
      break;
    }
    case 'dot': {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cmd.cx, cmd.cy, cmd.radius, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = cmd.color;
      ctx.stroke();
      ctx.restore();
      break;
    }
    case 'text': {
      ctx.save();
      ctx.font = cmd.font;
      ctx.fillStyle = cmd.color;
      ctx.textBaseline = 'top';
      for (let i = 0; i < cmd.lines.length; i++) {
        const line = cmd.lines[i];
        if (line) {
          ctx.fillText(line, cmd.x, cmd.y + i * cmd.lineHeightPx);
        }
      }
      ctx.restore();
      break;
    }
    case 'pill': {
      ctx.save();
      drawRoundedRectPath(ctx, cmd.x, cmd.y, cmd.width, cmd.height, 3);
      if (cmd.fillColor) {
        ctx.fillStyle = cmd.fillColor;
        ctx.fill();
      }
      ctx.strokeStyle = cmd.borderColor;
      ctx.lineWidth = 1;
      ctx.stroke();
      if (cmd.text) {
        ctx.font = cmd.font;
        ctx.fillStyle = cmd.textColor;
        ctx.textBaseline = 'top';
        ctx.fillText(cmd.text, cmd.x + cmd.padX, cmd.y + cmd.padY, Math.max(10, cmd.width - cmd.padX * 2));
      }
      ctx.restore();
      break;
    }
    case 'image': {
      ctx.save();
      ctx.drawImage(cmd.drawable, cmd.x, cmd.y, cmd.width, cmd.height);
      ctx.strokeStyle = '#ececec';
      ctx.lineWidth = 1;
      ctx.strokeRect(cmd.x + 0.5, cmd.y + 0.5, cmd.width - 1, cmd.height - 1);
      ctx.restore();
      break;
    }
    case 'missing': {
      ctx.save();
      ctx.fillStyle = '#fafafa';
      ctx.fillRect(cmd.x, cmd.y, cmd.width, cmd.height);
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = '#d9d9d9';
      ctx.lineWidth = 1;
      ctx.strokeRect(cmd.x + 0.5, cmd.y + 0.5, cmd.width - 1, cmd.height - 1);
      ctx.setLineDash([]);
      ctx.font = cmd.font;
      ctx.fillStyle = '#9c9c9c';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const totalTextH = cmd.lines.length * cmd.lineHeightPx;
      const startY = cmd.y + Math.max(6, (cmd.height - totalTextH) * 0.5);
      const centerX = cmd.x + cmd.width * 0.5;
      for (let i = 0; i < cmd.lines.length; i++) {
        const line = cmd.lines[i];
        if (line) {
          ctx.fillText(line, centerX, startY + i * cmd.lineHeightPx, cmd.width - 12);
        }
      }
      ctx.restore();
      break;
    }
  }
}

function clampScale(requestedScale: number | undefined, logicalWidth: number, logicalHeight: number): number {
  let scale =
    typeof requestedScale === 'number' && Number.isFinite(requestedScale) && requestedScale > 0
      ? requestedScale
      : DEFAULT_SCALE;

  const limit = Math.min(
    MAX_SIDE / logicalWidth,
    MAX_SIDE / logicalHeight,
    Math.sqrt(MAX_PIXELS / (logicalWidth * logicalHeight))
  );
  if (limit < scale) {
    scale = Math.max(MIN_SCALE, Math.floor(limit * 100) / 100);
  }
  return scale;
}

/**
 * 方案 A：使用 Canvas 2D 直接排版并绘制打印大纲，生成 PNG Blob 与字节数组。
 */
export async function exportOutlineToPng(
  opts: ExportOutlinePngOptions
): Promise<ExportOutlinePngResult> {
  await waitForFontsReady();
  const typo = resolveEffectiveTypography(opts);
  const { map: images, cleanup } = await preloadImages(opts.store, opts.assets, opts.scope);

  try {
    const measureCanvas = document.createElement('canvas');
    const measureCtx = measureCanvas.getContext('2d');
    if (!measureCtx) {
      throw new Error('无法创建 Canvas 2D 测量上下文');
    }

    // 第 1 遍：精确测量与排版布局
    const layout = layoutOutline(
      measureCtx,
      opts.store,
      opts.assets,
      images,
      typo,
      opts.scope
    );

    const actualScale = clampScale(opts.scale, layout.logicalWidth, layout.logicalHeight);
    const pixelWidth = Math.max(1, Math.round(layout.logicalWidth * actualScale));
    const pixelHeight = Math.max(1, Math.round(layout.logicalHeight * actualScale));

    // 第 2 遍：在白底 Canvas 2D 上绘制
    const canvas = document.createElement('canvas');
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('无法创建 Canvas 2D 绘图上下文');
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pixelWidth, pixelHeight);
    ctx.setTransform(actualScale, 0, 0, actualScale, 0, 0);

    // 层序：分支竖线 -> 圆点/水平线/底框 -> 正文/图片/胶囊标签
    for (const cmd of layout.vlines) paintCommand(ctx, cmd);
    for (const cmd of layout.bgCmds) paintCommand(ctx, cmd);
    for (const cmd of layout.fgCmds) paintCommand(ctx, cmd);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((out) => {
        if (out) resolve(out);
        else reject(new Error('生成 PNG 图片失败'));
      }, 'image/png');
    });

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const fileName = `${safeFileName(opts.store.project.meta.title)}.png`;

    return {
      blob,
      bytes,
      width: pixelWidth,
      height: pixelHeight,
      scale: actualScale,
      fileName,
    };
  } finally {
    cleanup();
  }
}

/**
 * 导出大纲为 PNG 并触发浏览器文件下载。
 */
export async function downloadOutlinePng(
  opts: ExportOutlinePngOptions
): Promise<ExportOutlinePngResult> {
  const result = await exportOutlineToPng(opts);
  const url = URL.createObjectURL(result.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = result.fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 2000);
  return result;
}
