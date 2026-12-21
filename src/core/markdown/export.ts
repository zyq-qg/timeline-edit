import type { Axis, LinkRef, Page, Project, TimelineNode } from '../model/types.ts';
import { ext, guessMime, hasOwn, mediaKind } from '../utils/format.ts';
import { writeZip, type ZipOutputEntry, type ZipWriteOptions } from '../zip/zip.ts';
import {
  LINK_LABEL,
  MEDIA_LABEL,
  baseName,
  encodeDestPath,
  encodeWebDest,
  escapeHeadingTitle,
  escapeLinkText,
  escapeMarkdownBody,
  formatBrokenLinkReason,
  formatBrokenLinkText,
  isAbsoluteLocalPath,
  normalizeWebTarget,
  relativePath,
  renderDowngradedTitle,
  toFileUrl,
} from './escape.ts';
import { createNameDeduper, createSlugger, dedupeMdName, safeMdName } from './slug.ts';

const MAX_EXPAND_ROUNDS = 300;
const MAX_TRAVERSAL_STEPS = 200_000;

export type MarkdownExportLevel = 'timeline' | 'page' | 'project';

export type MarkdownExportWarningKind =
  | 'external-node'
  | 'external-axis'
  | 'deep-target'
  | 'broken-node';

export interface MarkdownExportLinkWarning {
  kind: MarkdownExportWarningKind;
  sourceNodeId: string;
  sourceAxisId: string;
  sourcePageId: string;
  sourceTitle: string;
  sourceAxisTitle: string;
  link: LinkRef;
  targetNodeId?: string;
  targetTitle: string;
  targetAxisTitle: string;
  targetPageTitle: string;
  targetAxisId: string | null;
  targetPageId?: string | null;
  targetUnfiled?: boolean;
  /** 是否可通过自动扩展导出时间轴来修复（未归类节点、≥7 层降级节点、缺失目标均为 false） */
  resolvableByExpanding: boolean;
}

export type MarkdownExportWarning = MarkdownExportLinkWarning | string;

export interface MarkdownExportOptions {
  /** 显式以整页勾选的页面 ID（仅用于让单轴页面按 page 形态打包为 `<页>.zip`） */
  explicitPageIds?: readonly string[];
}

export type AssetBytesGetter = (assetId: string) => Uint8Array | null | undefined;

export interface MarkdownExportPrecheck {
  level: MarkdownExportLevel;
  axisIds: string[];
  pageIds: string[];
  warnings: MarkdownExportLinkWarning[];
  addAxisIds: string[];
  unresolvableWarnings: MarkdownExportLinkWarning[];
}

export interface ExpandExportResult {
  axisIds: string[];
  addedAxisIds: string[];
  rounds: number;
  converged: boolean;
  warnings: MarkdownExportLinkWarning[];
  unresolvableWarnings: MarkdownExportLinkWarning[];
}

export interface MarkdownExportStats {
  pages: number;
  axes: number;
  nodes: number;
  media: number;
  files: number;
  linksDowngraded: number;
}

export interface MarkdownExportMeta {
  level: MarkdownExportLevel;
  warnings: MarkdownExportWarning[];
  notes: string[];
  stats: MarkdownExportStats;
}

export interface MarkdownSingleFileExport extends MarkdownExportMeta {
  kind: 'md';
  fileName: string;
  text: string;
}

export interface MarkdownZipExport extends MarkdownExportMeta {
  kind: 'zip';
  fileName: string;
  entries: ZipOutputEntry[];
}

export type MarkdownExportResult = MarkdownSingleFileExport | MarkdownZipExport;

export type PackedMarkdownExportResult =
  | MarkdownSingleFileExport
  | (MarkdownZipExport & { bytes: Uint8Array });

/* ------------------------------------------------------------------ */
/* 内部结构                                                             */
/* ------------------------------------------------------------------ */

interface SelectedPageEntry {
  page: Page;
  axes: Axis[];
  explicit: boolean;
}

interface AxisRef {
  page: Page;
  axis: Axis;
  pageId: string;
  axisId: string;
  title: string;
  base: string;
  file: string;
  relPath: string;
  folder: string;
  assetPrefix: string;
}

interface PageRef {
  page: Page;
  title: string;
  folder: string;
  axes: AxisRef[];
  explicit: boolean;
}

interface NodeExportInfo {
  nodeId: string;
  axisId: string;
  pageId: string;
  depth: number;
  slug: string | null;
  axisRef: AxisRef;
}

interface PreparedExport {
  level: MarkdownExportLevel;
  projectFolder: string;
  pages: PageRef[];
  axisInfo: Map<string, AxisRef>;
  nodeInfo: Map<string, NodeExportInfo>;
  axisIds: string[];
  selectedPageIds: string[];
  warnings: MarkdownExportLinkWarning[];
  addAxisIds: string[];
  unresolvableWarnings: MarkdownExportLinkWarning[];
}

interface FoundAxisRef {
  page: Page;
  axis: Axis;
}

interface DescribedNode {
  title: string;
  axisTitle: string;
  pageTitle: string;
  axisId: string | null;
  pageId: string | null;
  unfiled: boolean;
}

interface RenderedLink {
  invalid: boolean;
  markdown?: string;
  text?: string;
  reason?: string;
}

function collectSelectedPages(
  project: Project,
  selectedAxisIds: readonly string[],
  opts?: MarkdownExportOptions
): { pages: SelectedPageEntry[]; level: MarkdownExportLevel } {
  const wanted = new Set(selectedAxisIds);
  const explicit = new Set(opts?.explicitPageIds ?? []);
  const pages: SelectedPageEntry[] = [];
  let totalAxes = 0;

  for (const page of project.pages) {
    const isExplicit = explicit.has(page.id);
    const axes = page.axes.filter((axis) => wanted.has(axis.id) || isExplicit);
    if (axes.length === 0) continue;
    pages.push({ page, axes, explicit: isExplicit });
    totalAxes += axes.length;
  }

  let level: MarkdownExportLevel = 'project';
  if (pages.length === 1) {
    const first = pages[0]!;
    level = totalAxes === 1 && !first.explicit ? 'timeline' : 'page';
  }
  return { pages, level };
}

function findAxisRef(project: Project, axisId: string): FoundAxisRef | null {
  for (const page of project.pages) {
    for (const axis of page.axes) {
      if (axis.id === axisId) return { page, axis };
    }
  }
  return null;
}

function describeNode(project: Project, nodeId: string): DescribedNode {
  if (!hasOwn(project.nodes, nodeId)) {
    return {
      title: '已失效的节点',
      axisTitle: '',
      pageTitle: '',
      axisId: null,
      pageId: null,
      unfiled: false,
    };
  }
  const targetNode = project.nodes[nodeId]!;

  for (const page of project.pages) {
    for (const axis of page.axes) {
      const stack: string[] = [];
      for (let i = axis.nodes.length - 1; i >= 0; i--) {
        const rid = axis.nodes[i];
        if (rid) stack.push(rid);
      }
      const seen = new Set<string>();
      let steps = 0;
      while (stack.length > 0 && steps++ < MAX_TRAVERSAL_STEPS) {
        const id = stack.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        if (id === nodeId) {
          return {
            title: targetNode.title || '未命名节点',
            axisTitle: axis.title || '未命名时间轴',
            pageTitle: page.title || '未命名页面',
            axisId: axis.id,
            pageId: page.id,
            unfiled: false,
          };
        }
        const n = hasOwn(project.nodes, id) ? project.nodes[id] : undefined;
        if (!n) continue;
        for (let k = n.children.length - 1; k >= 0; k--) {
          const cid = n.children[k];
          if (cid) stack.push(cid);
        }
      }
    }

    // 检查未归类节点及其子树
    const uStack: string[] = [];
    for (let i = page.unfiled.length - 1; i >= 0; i--) {
      const rid = page.unfiled[i];
      if (rid) uStack.push(rid);
    }
    const uSeen = new Set<string>();
    let uSteps = 0;
    while (uStack.length > 0 && uSteps++ < MAX_TRAVERSAL_STEPS) {
      const id = uStack.pop()!;
      if (uSeen.has(id)) continue;
      uSeen.add(id);
      if (id === nodeId) {
        return {
          title: targetNode.title || '未命名节点',
          axisTitle: '',
          pageTitle: page.title || '未命名页面',
          axisId: null,
          pageId: page.id,
          unfiled: true,
        };
      }
      const n = hasOwn(project.nodes, id) ? project.nodes[id] : undefined;
      if (!n) continue;
      for (let k = n.children.length - 1; k >= 0; k--) {
        const cid = n.children[k];
        if (cid) uStack.push(cid);
      }
    }
  }

  return {
    title: targetNode.title || '未命名节点',
    axisTitle: '',
    pageTitle: '',
    axisId: null,
    pageId: null,
    unfiled: false,
  };
}

function defaultLabel(project: Project, link: LinkRef): string {
  if (link.label) return link.label;
  if (link.type === 'web') {
    return String(link.target || '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
  }
  if (link.type === 'file') {
    return baseName(link.target) || link.target;
  }
  if (link.type === 'node') {
    const n = hasOwn(project.nodes, link.target) ? project.nodes[link.target] : undefined;
    return n ? n.title || '未命名节点' : '已失效的节点';
  }
  if (link.type === 'axis') {
    const fa = findAxisRef(project, link.target);
    return fa ? fa.axis.title || '未命名时间轴' : '已失效的时间轴';
  }
  return link.target || '';
}

function prepareExport(
  project: Project,
  selectedAxisIds: readonly string[],
  opts?: MarkdownExportOptions
): PreparedExport {
  const { pages: selectedPages, level } = collectSelectedPages(project, selectedAxisIds, opts);
  if (selectedPages.length === 0) {
    throw new Error('请至少选择一条时间轴');
  }

  const projectFolder = safeMdName(project.meta.title, '未命名项目');
  const pageFolderDeduper = createNameDeduper();
  const pages: PageRef[] = [];
  const axisInfo = new Map<string, AxisRef>();
  const nodeInfo = new Map<string, NodeExportInfo>();
  const allAxisIds: string[] = [];
  const orderedNodes: Array<{ node: TimelineNode; info: NodeExportInfo }> = [];

  for (const entry of selectedPages) {
    const page = entry.page;
    const folder = pageFolderDeduper.next(safeMdName(page.title, '未命名页面'), '');
    const axisFileDeduper = createNameDeduper();
    const pageRef: PageRef = {
      page,
      title: page.title || '未命名页面',
      folder,
      axes: [],
      explicit: entry.explicit,
    };

    for (const axis of entry.axes) {
      const base = safeMdName(axis.title, '未命名时间轴');
      const file = axisFileDeduper.next(base, '.md');
      const relPath =
        level === 'timeline'
          ? file
          : level === 'page'
            ? `${folder}/${file}`
            : `${projectFolder}/${folder}/${file}`;
      const assetPrefix =
        level === 'timeline'
          ? 'assets/'
          : level === 'page'
            ? `${folder}/assets/`
            : `${projectFolder}/${folder}/assets/`;

      const axisRef: AxisRef = {
        page,
        axis,
        pageId: page.id,
        axisId: axis.id,
        title: axis.title || '未命名时间轴',
        base,
        file,
        relPath,
        folder,
        assetPrefix,
      };
      pageRef.axes.push(axisRef);
      axisInfo.set(axis.id, axisRef);
      allAxisIds.push(axis.id);

      // 显式栈先序分配锚点（仅 H1–H6 节点有 slug，第 7 层及更深为 null）
      const slugger = createSlugger();
      const seen = new Set<string>();
      const stack: Array<{ id: string; depth: number }> = [];
      for (let i = axis.nodes.length - 1; i >= 0; i--) {
        const rid = axis.nodes[i];
        if (rid) stack.push({ id: rid, depth: 1 });
      }
      let steps = 0;
      while (stack.length > 0 && steps++ < MAX_TRAVERSAL_STEPS) {
        const item = stack.pop()!;
        if (seen.has(item.id) || !hasOwn(project.nodes, item.id)) continue;
        seen.add(item.id);
        const node = project.nodes[item.id]!;
        const slug = item.depth <= 6 ? slugger.next(node.title || '') : null;
        const ni: NodeExportInfo = {
          nodeId: item.id,
          axisId: axis.id,
          pageId: page.id,
          depth: item.depth,
          slug,
          axisRef,
        };
        nodeInfo.set(item.id, ni);
        orderedNodes.push({ node, info: ni });

        for (let c = node.children.length - 1; c >= 0; c--) {
          const cid = node.children[c];
          if (cid) stack.push({ id: cid, depth: item.depth + 1 });
        }
      }
    }

    pages.push(pageRef);
  }

  const allAxisIdSet = new Set(allAxisIds);
  const addAxisIdSet = new Set<string>();
  const addAxisIds: string[] = [];
  const warnings: MarkdownExportLinkWarning[] = [];
  const unresolvableWarnings: MarkdownExportLinkWarning[] = [];

  const pushAddAxisId = (id: string | null | undefined): void => {
    if (id && !allAxisIdSet.has(id) && !addAxisIdSet.has(id)) {
      addAxisIdSet.add(id);
      addAxisIds.push(id);
    }
  };

  for (const { node, info: ni } of orderedNodes) {
    const sourceAxis = ni.axisRef;
    for (const link of node.links) {
      if (link.type === 'web' || link.type === 'file') continue;

      if (link.type === 'node') {
        if (!hasOwn(project.nodes, link.target)) {
          const w: MarkdownExportLinkWarning = {
            kind: 'broken-node',
            sourceNodeId: node.id,
            sourceAxisId: sourceAxis.axisId,
            sourcePageId: sourceAxis.pageId,
            sourceTitle: node.title || '未命名节点',
            sourceAxisTitle: sourceAxis.title,
            link,
            targetTitle: '不存在的节点',
            targetAxisTitle: '',
            targetPageTitle: '',
            targetAxisId: null,
            resolvableByExpanding: false,
          };
          warnings.push(w);
          unresolvableWarnings.push(w);
          continue;
        }

        const targetInfo = nodeInfo.get(link.target);
        if (!targetInfo) {
          const d = describeNode(project, link.target);
          const resolvable = Boolean(d.axisId && !d.unfiled);
          const w: MarkdownExportLinkWarning = {
            kind: 'external-node',
            sourceNodeId: node.id,
            sourceAxisId: sourceAxis.axisId,
            sourcePageId: sourceAxis.pageId,
            sourceTitle: node.title || '未命名节点',
            sourceAxisTitle: sourceAxis.title,
            link,
            targetNodeId: link.target,
            targetTitle: d.title,
            targetAxisTitle: d.axisTitle,
            targetPageTitle: d.pageTitle,
            targetAxisId: d.axisId,
            targetPageId: d.pageId,
            targetUnfiled: d.unfiled,
            resolvableByExpanding: resolvable,
          };
          warnings.push(w);
          if (resolvable) pushAddAxisId(d.axisId);
          else unresolvableWarnings.push(w);
        } else if (targetInfo.slug === null) {
          const dt = describeNode(project, link.target);
          const w: MarkdownExportLinkWarning = {
            kind: 'deep-target',
            sourceNodeId: node.id,
            sourceAxisId: sourceAxis.axisId,
            sourcePageId: sourceAxis.pageId,
            sourceTitle: node.title || '未命名节点',
            sourceAxisTitle: sourceAxis.title,
            link,
            targetNodeId: link.target,
            targetTitle: dt.title,
            targetAxisTitle: dt.axisTitle,
            targetPageTitle: dt.pageTitle,
            targetAxisId: dt.axisId,
            targetPageId: dt.pageId,
            resolvableByExpanding: false,
          };
          warnings.push(w);
          unresolvableWarnings.push(w);
        }
      } else if (link.type === 'axis') {
        if (!axisInfo.has(link.target)) {
          const fa = findAxisRef(project, link.target);
          const resolvable = fa !== null;
          const targetAxisTitle = fa ? fa.axis.title || '未命名时间轴' : '不存在的时间轴';
          const w: MarkdownExportLinkWarning = {
            kind: 'external-axis',
            sourceNodeId: node.id,
            sourceAxisId: sourceAxis.axisId,
            sourcePageId: sourceAxis.pageId,
            sourceTitle: node.title || '未命名节点',
            sourceAxisTitle: sourceAxis.title,
            link,
            targetTitle: targetAxisTitle,
            targetAxisId: link.target,
            targetAxisTitle,
            targetPageTitle: fa ? fa.page.title || '未命名页面' : '',
            targetPageId: fa ? fa.page.id : null,
            resolvableByExpanding: resolvable,
          };
          warnings.push(w);
          if (resolvable) pushAddAxisId(link.target);
          else unresolvableWarnings.push(w);
        }
      }
    }
  }

  return {
    level,
    projectFolder,
    pages,
    axisInfo,
    nodeInfo,
    axisIds: allAxisIds,
    selectedPageIds: pages.map((p) => p.page.id),
    warnings,
    addAxisIds,
    unresolvableWarnings,
  };
}

function renderLink(
  project: Project,
  link: LinkRef,
  sourceAxisRef: AxisRef,
  prepared: PreparedExport
): RenderedLink {
  const label = defaultLabel(project, link);
  const escapedLabel = escapeLinkText(label);

  if (link.type === 'web') {
    const url = normalizeWebTarget(link.target);
    return { invalid: false, markdown: `[${escapedLabel}](${encodeWebDest(url)})` };
  }
  if (link.type === 'file') {
    const fileDest = isAbsoluteLocalPath(link.target)
      ? toFileUrl(link.target)
      : encodeDestPath(link.target);
    return { invalid: false, markdown: `[${escapedLabel}](${fileDest})` };
  }
  if (link.type === 'axis') {
    const targetAxis = prepared.axisInfo.get(link.target);
    if (targetAxis) {
      const rel = relativePath(sourceAxisRef.relPath, targetAxis.relPath);
      return { invalid: false, markdown: `[${escapedLabel}](${encodeDestPath(rel)})` };
    }
    const fa = findAxisRef(project, link.target);
    const reason = formatBrokenLinkReason({
      kind: 'external-axis',
      targetAxisTitle: fa ? fa.axis.title || '未命名时间轴' : '不存在',
      targetPageTitle: fa ? fa.page.title || '未命名页面' : undefined,
    });
    return {
      invalid: true,
      text: formatBrokenLinkText(label, reason),
      reason,
    };
  }
  if (link.type === 'node') {
    const target = prepared.nodeInfo.get(link.target);
    if (target && target.slug !== null) {
      const dest =
        target.axisId === sourceAxisRef.axisId
          ? `#${target.slug}`
          : `${encodeDestPath(relativePath(sourceAxisRef.relPath, target.axisRef.relPath))}#${target.slug}`;
      return { invalid: false, markdown: `[${escapedLabel}](${dest})` };
    }
    if (target) {
      const targetNode = hasOwn(project.nodes, link.target)
        ? project.nodes[link.target]
        : undefined;
      const reason = formatBrokenLinkReason({
        kind: 'deep-target',
        targetTitle: targetNode?.title || '未命名节点',
        targetAxisTitle: target.axisRef.title,
      });
      return {
        invalid: true,
        text: formatBrokenLinkText(label, reason),
        reason,
      };
    }
    if (!hasOwn(project.nodes, link.target)) {
      const reason = formatBrokenLinkReason({ kind: 'broken-node' });
      return {
        invalid: true,
        text: formatBrokenLinkText(label, reason),
        reason,
      };
    }
    const d = describeNode(project, link.target);
    const reason = formatBrokenLinkReason({
      kind: 'external-node',
      targetTitle: d.title,
      targetAxisTitle: d.axisTitle,
      targetPageTitle: d.pageTitle,
      targetUnfiled: d.unfiled,
    });
    return {
      invalid: true,
      text: formatBrokenLinkText(label, reason),
      reason,
    };
  }

  const reason = formatBrokenLinkReason({ kind: 'unknown-type' });
  return {
    invalid: true,
    text: formatBrokenLinkText(label, reason),
    reason,
  };
}

interface PageExportContext {
  usedAssetNames: Set<string>;
  assets: ZipOutputEntry[];
  assetPrefix: string;
}

function serializeAxisMd(
  project: Project,
  axisRef: AxisRef,
  prepared: PreparedExport,
  pageCtx: PageExportContext,
  getAssetBytes: AssetBytesGetter | undefined
): { text: string; warnings: string[]; nodeCount: number; mediaCount: number } {
  const warnings: string[] = [];
  const lines: string[] = [];
  const seen = new Set<string>();
  let nodeCount = 0;
  let mediaCount = 0;

  const pushBlock = (text: string): void => {
    if (!text) return;
    if (lines.length > 0) lines.push('');
    for (const ln of text.split('\n')) {
      lines.push(ln);
    }
  };

  const buildMediaLines = (node: TimelineNode): string[] => {
    const out: string[] = [];
    for (const item of node.media) {
      const asset = hasOwn(project.assets, item.asset) ? project.assets[item.asset] : undefined;
      const caption = String(item.caption || '').replace(/\r?\n/g, ' ').trim();
      if (!asset) {
        warnings.push(`节点「${node.title || '未命名节点'}」引用的素材记录已丢失`);
        out.push(`（媒体未导出：素材记录缺失${caption ? ` · ${caption}` : ''}）`);
        continue;
      }
      const bytes = getAssetBytes ? getAssetBytes(item.asset) : null;
      if (!bytes) {
        warnings.push(
          `节点「${node.title || '未命名节点'}」的媒体「${asset.name}」当前没有文件内容，只保留了占位文字`
        );
        out.push(`（媒体未导出：${asset.name}${caption ? ` · ${caption}` : ''}）`);
        continue;
      }

      const originalName = String(asset.name || item.asset || 'media');
      const originalExt = ext(originalName);
      const originalStem = originalExt
        ? originalName.slice(0, -(originalExt.length + 1))
        : originalName;
      const fname = dedupeMdName(
        safeMdName(originalStem, item.asset),
        `.${originalExt || 'bin'}`,
        pageCtx.usedAssetNames
      );
      pageCtx.assets.push({
        name: `${pageCtx.assetPrefix}${fname}`,
        bytes,
      });

      const rel = `assets/${encodeDestPath(fname)}`;
      const kind = mediaKind(asset.mime || guessMime(asset.name));
      const escCaption = escapeLinkText(caption);
      if (kind === 'image') {
        out.push(`![${escCaption}](${rel})`);
      } else if (kind === 'video') {
        out.push(`[${caption ? `视频：${escCaption}` : '视频'}](${rel})`);
      } else if (kind === 'audio') {
        out.push(`[${caption ? `音频：${escCaption}` : '音频'}](${rel})`);
      } else {
        out.push(`[${escCaption || escapeLinkText(asset.name)}](${rel})`);
      }
    }
    return out;
  };

  const stack: Array<{ id: string; depth: number }> = [];
  for (let i = axisRef.axis.nodes.length - 1; i >= 0; i--) {
    const rid = axisRef.axis.nodes[i];
    if (rid) stack.push({ id: rid, depth: 1 });
  }

  let steps = 0;
  while (stack.length > 0 && steps++ < MAX_TRAVERSAL_STEPS) {
    const frame = stack.pop()!;
    if (seen.has(frame.id) || !hasOwn(project.nodes, frame.id)) continue;
    seen.add(frame.id);
    const node = project.nodes[frame.id]!;
    nodeCount++;
    mediaCount += node.media.length;

    if (frame.depth > 6) {
      // 第 7 层及更深子树按先序降级合入最近 H6 节点正文
      const parts: string[] = [];
      parts.push(renderDowngradedTitle(node.title || '未命名节点'));
      if (node.time && node.time.trim()) {
        parts.push(`时刻：${node.time.replace(/\r?\n/g, ' ').trim()}`);
      }
      if (node.body && node.body.trim()) {
        parts.push(escapeMarkdownBody(node.body));
      }
      const downMedia = buildMediaLines(node);
      if (downMedia.length > 0) {
        parts.push(downMedia.join('\n\n'));
      }
      const downLinks: string[] = [];
      for (const link of node.links) {
        const r = renderLink(project, link, axisRef, prepared);
        downLinks.push(r.invalid ? (r.text ?? '') : `- ${r.markdown ?? ''}`);
      }
      if (downLinks.length > 0) {
        parts.push(downLinks.join('\n'));
      }
      pushBlock(parts.join('\n\n'));
    } else {
      const title = escapeHeadingTitle(node.title || '');
      const hashes = '#'.repeat(frame.depth);
      pushBlock(title ? `${hashes} ${title}` : hashes);

      if (node.time && node.time.trim()) {
        pushBlock(`> 时刻：${node.time.replace(/\r?\n/g, ' ').trim()}`);
      }
      if (node.body && node.body.trim()) {
        pushBlock(escapeMarkdownBody(node.body));
      }
      const media = buildMediaLines(node);
      if (media.length > 0) {
        pushBlock(`${MEDIA_LABEL}\n\n${media.join('\n\n')}`);
      }
      const validLinks: string[] = [];
      const invalidLinks: string[] = [];
      for (const link of node.links) {
        const r = renderLink(project, link, axisRef, prepared);
        if (r.invalid) invalidLinks.push(r.text ?? '');
        else validLinks.push(`- ${r.markdown ?? ''}`);
      }
      if (validLinks.length > 0) {
        pushBlock(`${LINK_LABEL}\n\n${validLinks.join('\n')}`);
      }
      if (invalidLinks.length > 0) {
        pushBlock(invalidLinks.join('\n\n'));
      }
    }

    for (let c = node.children.length - 1; c >= 0; c--) {
      const cid = node.children[c];
      if (cid) stack.push({ id: cid, depth: frame.depth + 1 });
    }
  }

  let text = lines.join('\n');
  if (text) text += '\n';
  return { text, warnings, nodeCount, mediaCount };
}

/* ------------------------------------------------------------------ */
/* 公共 API                                                             */
/* ------------------------------------------------------------------ */

/** 导出前范围外链接预检（不读取素材字节） */
export function precheckMarkdownExport(
  project: Project,
  selectedAxisIds: readonly string[],
  opts?: MarkdownExportOptions
): MarkdownExportPrecheck {
  const prepared = prepareExport(project, selectedAxisIds, opts);
  return {
    level: prepared.level,
    axisIds: prepared.axisIds,
    pageIds: prepared.selectedPageIds,
    warnings: prepared.warnings,
    addAxisIds: prepared.addAxisIds,
    unresolvableWarnings: prepared.unresolvableWarnings,
  };
}

/**
 * 一键扩展目标时间轴循环收敛（上限 300 轮）。
 * 指向未归类节点或 ≥7 层降级节点的链接不会触发扩轴，且会保留在 `unresolvableWarnings` 中。
 */
export function expandExportSelectionForLinks(
  project: Project,
  selectedAxisIds: readonly string[],
  opts?: MarkdownExportOptions
): ExpandExportResult {
  const currentSet = new Set(selectedAxisIds);
  const currentIds = Array.from(currentSet);
  const initialSet = new Set(currentIds);
  const addedAxisIds: string[] = [];
  let rounds = 0;
  let converged = false;
  let last: MarkdownExportPrecheck = precheckMarkdownExport(project, currentIds, opts);

  while (rounds < MAX_EXPAND_ROUNDS) {
    rounds++;
    const toAdd = last.addAxisIds.filter((id) => !currentSet.has(id));
    if (toAdd.length === 0) {
      converged = true;
      break;
    }
    for (const id of toAdd) {
      currentSet.add(id);
      currentIds.push(id);
      if (!initialSet.has(id)) addedAxisIds.push(id);
    }
    last = precheckMarkdownExport(project, currentIds, opts);
  }

  return {
    axisIds: currentIds,
    addedAxisIds,
    rounds,
    converged,
    warnings: last.warnings,
    unresolvableWarnings: last.unresolvableWarnings,
  };
}

/**
 * 构建 Markdown 导出结果，按勾选范围自动判定 4 种输出形态：
 * 1. 单轴无媒体 → `{ kind: 'md', fileName: '<轴>.md', text }`
 * 2. 单轴有媒体 → `{ kind: 'zip', fileName: '<轴>.zip', entries }`（根目录 `<轴>.md` + `assets/`）
 * 3. 单页/同页多轴 → `{ kind: 'zip', fileName: '<页面>.zip', entries }`（`<页>/<轴>.md` + `<页>/assets/`）
 * 4. 跨页多选 → `{ kind: 'zip', fileName: '<项目>.zip', entries }`（`<项目>/<页>/<轴>.md` + 各页 `assets/`）
 */
export function buildMarkdownExport(
  project: Project,
  selectedAxisIds: readonly string[],
  getAssetBytes?: AssetBytesGetter,
  opts?: MarkdownExportOptions
): MarkdownExportResult {
  const prepared = prepareExport(project, selectedAxisIds, opts);
  const encoder = new TextEncoder();
  const entries: ZipOutputEntry[] = [];
  const warnings: MarkdownExportWarning[] = [...prepared.warnings];
  const notes: string[] = [];
  let nodeCount = 0;
  let mediaCount = 0;
  let singleMdText = '';
  let singleMdFileName = '';
  let hasMediaAsset = false;

  for (const pageRef of prepared.pages) {
    const pageCtx: PageExportContext = {
      usedAssetNames: new Set<string>(),
      assets: [],
      assetPrefix: pageRef.axes[0]?.assetPrefix ?? '',
    };

    for (const axisRef of pageRef.axes) {
      const res = serializeAxisMd(project, axisRef, prepared, pageCtx, getAssetBytes);
      for (const w of res.warnings) warnings.push(w);
      nodeCount += res.nodeCount;
      mediaCount += res.mediaCount;
      if (!singleMdFileName) {
        singleMdFileName = axisRef.relPath;
        singleMdText = res.text;
      }
      entries.push({
        name: axisRef.relPath,
        bytes: encoder.encode(res.text),
      });
    }

    if (pageCtx.assets.length > 0) {
      hasMediaAsset = true;
      for (const a of pageCtx.assets) {
        entries.push(a);
      }
    }

    const unfiledCount = pageRef.page.unfiled.length;
    if (unfiledCount > 0) {
      notes.push(
        `页面《${pageRef.title}》有 ${unfiledCount} 个未归类节点，不属于任何时间轴，未导出`
      );
    }
  }

  const downgradedCount = prepared.warnings.length;
  if (downgradedCount > 0) {
    notes.push(`有 ${downgradedCount} 条链接已降级为失效链接文本`);
  }

  const stats: MarkdownExportStats = {
    pages: prepared.pages.length,
    axes: prepared.axisIds.length,
    nodes: nodeCount,
    media: mediaCount,
    files: entries.length,
    linksDowngraded: downgradedCount,
  };

  if (prepared.level === 'timeline' && !hasMediaAsset) {
    return {
      kind: 'md',
      fileName: singleMdFileName,
      text: singleMdText,
      level: prepared.level,
      warnings,
      notes,
      stats,
    };
  }

  const zipFileName =
    prepared.level === 'timeline'
      ? `${prepared.pages[0]!.axes[0]!.base}.zip`
      : prepared.level === 'page'
        ? `${prepared.pages[0]!.folder}.zip`
        : `${prepared.projectFolder}.zip`;

  return {
    kind: 'zip',
    fileName: zipFileName,
    entries,
    level: prepared.level,
    warnings,
    notes,
    stats,
  };
}

/** 将 zip 形态导出结果直接通过 `writeZip` 打包为 `Uint8Array` */
export async function packMarkdownExportZip(
  exported: MarkdownZipExport,
  zipOpts?: ZipWriteOptions
): Promise<Uint8Array> {
  return await writeZip(exported.entries, zipOpts);
}

/** 构建并打包 Markdown 导出的异步便捷函数（zip 形态自动调用 `writeZip`） */
export async function exportMarkdown(
  project: Project,
  selectedAxisIds: readonly string[],
  getAssetBytes?: AssetBytesGetter,
  opts?: MarkdownExportOptions,
  zipOpts?: ZipWriteOptions
): Promise<PackedMarkdownExportResult> {
  const result = buildMarkdownExport(project, selectedAxisIds, getAssetBytes, opts);
  if (result.kind === 'md') {
    return result;
  }
  const bytes = await writeZip(result.entries, zipOpts);
  return { ...result, bytes };
}
