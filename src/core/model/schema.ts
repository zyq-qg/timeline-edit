import * as v from 'valibot';
import { FORMAT, LINK_TYPES, VERSION, type LinkType } from '../constants.ts';
import { connectorStyle } from '../utils/color.ts';
import { cnNum, ext, guessMime, hasOwn, setOwn } from '../utils/format.ts';
import { uid } from '../utils/id.ts';
import { emptyProject, findAxis } from './tree.ts';
import type {
  Asset,
  Axis,
  LinkRef,
  MediaRef,
  Page,
  Project,
  TimelineNode,
  ViewState,
} from './types.ts';

const PlainObjectSchema = v.custom<Record<string, unknown>>(
  (input) => typeof input === 'object' && input !== null && !Array.isArray(input),
  '项目文件内容为空或不是有效的 JSON'
);

const HeaderSchema = v.object({
  format: v.literal(FORMAT),
  version: v.number(),
});

export interface NormalizeResult {
  project: Project;
  warnings: string[];
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function asString(val: unknown, fallback = ''): string {
  if (val === null || val === undefined) return fallback;
  return typeof val === 'string' ? val : String(val);
}

/**
 * 校验并规范化 v4 项目 JSON。
 * 保证任何非法或畸形输入只抛出带中文说明的 Error，绝不抛出原生 TypeError/RangeError，
 * 且绝不污染 Object.prototype，深层树一律使用显式栈遍历。
 */
export function normalizeProject(rawInput: unknown): NormalizeResult {
  const objCheck = v.safeParse(PlainObjectSchema, rawInput);
  if (!objCheck.success) {
    throw new Error('项目文件内容为空或不是有效的 JSON');
  }
  const raw = objCheck.output;

  if (raw.format !== FORMAT) {
    throw new Error(
      `这不是时间轴编辑工具的项目文件（format 字段为 ${JSON.stringify(raw.format)}）`
    );
  }

  const rawVer = raw.version;
  const numVer =
    typeof rawVer === 'number'
      ? rawVer
      : typeof rawVer === 'string' && rawVer.trim() !== ''
        ? Number(rawVer)
        : Number.NaN;

  if (!Number.isFinite(numVer) || !Number.isInteger(numVer) || numVer < 1) {
    throw new Error('项目文件缺少有效的版本号');
  }
  if (numVer < VERSION) {
    throw new Error(
      `该项目为旧版格式（文件版本 ${numVer}），当前 v1.0 仅支持版本 ${VERSION}`
    );
  }
  if (numVer > VERSION) {
    throw new Error(
      `该项目由更新版本的工具创建（文件版本 ${numVer}，当前程序支持到 ${VERSION}），请升级工具后再打开`
    );
  }

  // 使用 HeaderSchema 做一次形式校验确认
  v.parse(HeaderSchema, { format: raw.format, version: numVer });

  const warnings: string[] = [];
  const now = new Date().toISOString();

  // 1. Meta
  const rawMeta = isPlainObject(raw.meta) ? raw.meta : {};
  const createdAt = asString(rawMeta.createdAt, now) || now;
  const updatedAt = asString(rawMeta.updatedAt, createdAt) || createdAt;
  const meta = {
    title: asString(rawMeta.title, '未命名项目') || '未命名项目',
    createdAt,
    updatedAt,
  };

  // 2. Assets
  const assets: Record<string, Asset> = {};
  if (isPlainObject(raw.assets)) {
    for (const id of Object.keys(raw.assets)) {
      if (!id) continue;
      const item = raw.assets[id];
      if (!isPlainObject(item)) continue;
      const name = asString(item.name, id) || id;
      const mime = asString(item.mime, '') || guessMime(name);
      const mode = item.mode === 'path' ? 'path' : 'embed';
      const path = asString(item.path, '');
      const rawFile = asString(item.file, '');
      const file =
        mode === 'path'
          ? ''
          : rawFile || `assets/${id}.${ext(name) || 'bin'}`;
      setOwn(assets, id, { name, mime, mode, path, file });
    }
  }

  // 3. Nodes (first pass: validate object & normalize fields except link target existence)
  const nodes: Record<string, TimelineNode> = {};
  const legacyCollapsed: Record<string, boolean> = {};

  if (raw.nodes !== undefined && raw.nodes !== null) {
    if (!isPlainObject(raw.nodes)) {
      throw new Error('项目节点表（nodes）的数据无效');
    }
    for (const id of Object.keys(raw.nodes)) {
      if (!id) continue;
      const item = raw.nodes[id];
      if (!isPlainObject(item)) {
        throw new Error(`节点「${id}」的数据无效`);
      }

      const media: MediaRef[] = [];
      if (Array.isArray(item.media)) {
        for (const m of item.media) {
          if (!isPlainObject(m)) continue;
          const assetId = asString(m.asset, '');
          if (!assetId || !hasOwn(assets, assetId)) continue;
          media.push({
            asset: assetId,
            caption: asString(m.caption, ''),
          });
        }
      }

      const rawLinks: LinkRef[] = [];
      if (Array.isArray(item.links)) {
        for (const l of item.links) {
          if (!isPlainObject(l)) continue;
          const lType = asString(l.type, '') as LinkType;
          if (!(LINK_TYPES as readonly string[]).includes(lType)) continue;
          const target = asString(l.target, '');
          if (!target) continue;
          rawLinks.push({
            type: lType,
            target,
            label: asString(l.label, ''),
          });
        }
      }

      const children: string[] = [];
      if (Array.isArray(item.children)) {
        for (const c of item.children) {
          if (typeof c === 'string' && c.length > 0) {
            children.push(c);
          }
        }
      }

      if (item.collapsed === true) {
        setOwn(legacyCollapsed, id, true);
      }

      setOwn(nodes, id, {
        id,
        title: asString(item.title, ''),
        body: asString(item.body, ''),
        time: asString(item.time, ''),
        color: asString(item.color, ''),
        media,
        links: rawLinks,
        children,
      });
    }
  }

  // 4. Pages & Axes (check duplicate Page IDs and duplicate Axis IDs globally)
  const pages: Page[] = [];
  const seenPages = new Set<string>();
  const seenAxes = new Set<string>();

  if (Array.isArray(raw.pages)) {
    for (let pi = 0; pi < raw.pages.length; pi++) {
      const rp = raw.pages[pi];
      if (!isPlainObject(rp)) continue;
      const pageId = asString(rp.id, '') || uid('pg');
      if (seenPages.has(pageId)) {
        throw new Error(`页面 ID 重复：${pageId}`);
      }
      seenPages.add(pageId);

      const pageTitle = asString(rp.title, '') || `页面${cnNum(pages.length + 1)}`;
      const axes: Axis[] = [];

      if (Array.isArray(rp.axes)) {
        for (let ai = 0; ai < rp.axes.length; ai++) {
          const ra = rp.axes[ai];
          if (!isPlainObject(ra)) continue;
          const axisId = asString(ra.id, '') || uid('ax');
          if (seenAxes.has(axisId)) {
            throw new Error(`时间轴 ID 重复：${axisId}`);
          }
          seenAxes.add(axisId);

          const defaultAxisTitle = axes.length === 0 ? '主时间轴' : `时间轴 ${axes.length + 1}`;
          const axisTitle = asString(ra.title, '') || defaultAxisTitle;
          const axisNodes: string[] = [];
          if (Array.isArray(ra.nodes)) {
            for (const nid of ra.nodes) {
              if (typeof nid === 'string' && hasOwn(nodes, nid)) {
                axisNodes.push(nid);
              }
            }
          }
          axes.push({ id: axisId, title: axisTitle, nodes: axisNodes });
        }
      }

      if (axes.length === 0) {
        let fallbackAxisId = uid('ax');
        while (seenAxes.has(fallbackAxisId)) fallbackAxisId = uid('ax');
        seenAxes.add(fallbackAxisId);
        axes.push({ id: fallbackAxisId, title: '主时间轴', nodes: [] });
      }

      const unfiled: string[] = [];
      if (Array.isArray(rp.unfiled)) {
        for (const nid of rp.unfiled) {
          if (typeof nid === 'string' && hasOwn(nodes, nid)) {
            unfiled.push(nid);
          }
        }
      }

      pages.push({ id: pageId, title: pageTitle, axes, unfiled });
    }
  }

  if (pages.length === 0) {
    const fallback = emptyProject(now);
    pages.push(...fallback.pages);
    warnings.push('项目里没有任何页面，已自动补一个空页面');
  }

  // 5. Explicit-stack tree validation (missing children, duplicate references, cycles)
  const visited = new Set<string>();

  const traverseRoots = (roots: readonly string[]): void => {
    const stack: string[] = [];
    for (let i = roots.length - 1; i >= 0; i--) {
      const r = roots[i];
      if (r !== undefined) stack.push(r);
    }
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (!hasOwn(nodes, id)) {
        throw new Error(`节点结构已损坏：找不到节点「${id}」`);
      }
      if (visited.has(id)) {
        throw new Error(`节点结构已损坏：节点「${id}」被重复引用或形成了环`);
      }
      visited.add(id);
      const node = nodes[id]!;
      for (let i = node.children.length - 1; i >= 0; i--) {
        const cid = node.children[i]!;
        if (!hasOwn(nodes, cid)) {
          throw new Error(`节点结构已损坏：找不到节点「${cid}」`);
        }
        stack.push(cid);
      }
    }
  };

  for (const page of pages) {
    for (const axis of page.axes) {
      traverseRoots(axis.nodes);
    }
    traverseRoots(page.unfiled);
  }

  // 6. Orphan node recovery (including disconnected subtrees & disconnected cycle detection)
  const allNodeIds = Object.keys(nodes);
  const unvisitedIds = allNodeIds.filter((id) => !visited.has(id));
  if (unvisitedIds.length > 0) {
    const unvisitedSet = new Set(unvisitedIds);
    const hasParentInUnvisited = new Set<string>();
    for (const id of unvisitedIds) {
      const node = nodes[id]!;
      for (const cid of node.children) {
        if (!hasOwn(nodes, cid)) {
          throw new Error(`节点结构已损坏：找不到节点「${cid}」`);
        }
        if (visited.has(cid)) {
          throw new Error(`节点结构已损坏：节点「${cid}」被重复引用或形成了环`);
        }
        if (unvisitedSet.has(cid)) {
          if (hasParentInUnvisited.has(cid)) {
            throw new Error(`节点结构已损坏：节点「${cid}」被重复引用或形成了环`);
          }
          hasParentInUnvisited.add(cid);
        }
      }
    }
    const orphanRoots = unvisitedIds.filter((id) => !hasParentInUnvisited.has(id));
    if (orphanRoots.length === 0) {
      throw new Error(`节点结构已损坏：节点「${unvisitedIds[0]}」被重复引用或形成了环`);
    }
    traverseRoots(orphanRoots);
    // 若仍有未访问孤儿（例如一组孤儿树之外另有一组孤立环）
    if (visited.size < allNodeIds.length) {
      const remaining = allNodeIds.find((id) => !visited.has(id))!;
      throw new Error(`节点结构已损坏：节点「${remaining}」被重复引用或形成了环`);
    }
    const firstPage = pages[0]!;
    firstPage.unfiled.push(...orphanRoots);
    warnings.push(
      `有 ${unvisitedIds.length} 个节点不在任何时间轴上，已放进「${firstPage.title}」的未归类区`
    );
  }

  // 7. Prune dangling or self-referential links with warning
  let droppedLinks = 0;
  const contentRef = { pages, nodes };
  for (const id of allNodeIds) {
    const node = nodes[id]!;
    const kept: LinkRef[] = [];
    for (const link of node.links) {
      if (link.type === 'node') {
        if (link.target === id || !hasOwn(nodes, link.target)) {
          droppedLinks++;
          continue;
        }
      } else if (link.type === 'axis') {
        if (!findAxis(contentRef, link.target)) {
          droppedLinks++;
          continue;
        }
      }
      kept.push(link);
    }
    node.links = kept;
  }
  if (droppedLinks > 0) {
    warnings.push(`有 ${droppedLinks} 个链接指向不存在的目标，已丢弃`);
  }

  // 8. ViewState normalization
  const rawView = isPlainObject(raw.viewState)
    ? raw.viewState
    : isPlainObject(raw.settings)
      ? raw.settings
      : {};
  const view = rawView.view === 'horizontal' ? 'horizontal' : 'vertical';
  const connector = connectorStyle(rawView.connector);
  const rawActivePage = asString(rawView.activePage, '');
  const activePage = pages.some((p) => p.id === rawActivePage)
    ? rawActivePage
    : pages[0]!.id;

  const collapsed: Record<string, boolean> = { ...legacyCollapsed };
  if (isPlainObject(rawView.collapsed)) {
    for (const id of Object.keys(rawView.collapsed)) {
      if (rawView.collapsed[id] === true && hasOwn(nodes, id) && nodes[id]!.children.length > 0) {
        setOwn(collapsed, id, true);
      }
    }
  }
  // 清理无子节点的折叠标记
  for (const id of Object.keys(collapsed)) {
    if (!hasOwn(nodes, id) || nodes[id]!.children.length === 0) {
      delete collapsed[id];
    }
  }

  const viewState: ViewState = {
    view,
    activePage,
    connector,
    collapsed,
  };

  return {
    project: {
      format: FORMAT,
      version: VERSION,
      meta,
      viewState,
      assets,
      pages,
      nodes,
    },
    warnings,
  };
}
