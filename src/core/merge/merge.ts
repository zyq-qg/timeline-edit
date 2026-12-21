import { diffLines } from 'diff';
import { FORMAT, VERSION, type ViewOrientation } from '../constants.ts';
import { normalizeProject } from '../model/schema.ts';
import { emptyProject } from '../model/tree.ts';
import type {
  Asset,
  Axis,
  LinkRef,
  MediaRef,
  Page,
  Project,
  ProjectContent,
  TimelineNode,
  ViewState,
} from '../model/types.ts';
import { pruneLinksInDraft } from '../ops/links-assets.ts';
import { connectorStyle } from '../utils/color.ts';
import { hasOwn, setOwn } from '../utils/format.ts';
import { uid } from '../utils/id.ts';

export type MergeSide = 'local' | 'draft';
export type MergeChoices = Record<string, MergeSide>;

export type MergeEntityType = 'page' | 'axis' | 'node' | 'asset';
export type MergeFieldEntityType = MergeEntityType | 'project';

export interface MergePlacement {
  container: string;
  index: number;
}

export interface ProjectIndex {
  pages: Record<string, Page>;
  axes: Record<string, Axis>;
  nodes: Record<string, TimelineNode>;
  assets: Record<string, Asset>;
  containers: Record<string, string[]>;
  placements: Record<string, MergePlacement>;
}

export interface MergeDeleteConflict {
  id: string;
  kind: 'delete';
  entityType: MergeEntityType;
  entityId: string;
  label: string;
  localExists: boolean;
  draftExists: boolean;
  localName: string;
  draftName: string;
}

export interface MergeFieldConflict {
  id: string;
  kind: 'field';
  entityType: MergeFieldEntityType;
  entityId: string;
  field: string;
  label: string;
  base: unknown;
  local: unknown;
  draft: unknown;
}

export interface MergePlacementConflict {
  id: string;
  kind: 'placement';
  entityType: 'page' | 'axis' | 'node';
  entityId: string;
  label: string;
  base: string | null;
  local: string | null;
  draft: string | null;
  localName: string;
  draftName: string;
}

export interface MergeOrderConflict {
  id: string;
  kind: 'order';
  container: string;
  label: string;
  base: string[];
  local: string[];
  draft: string[];
  localNames: string[];
  draftNames: string[];
}

export type MergeConflict =
  | MergeDeleteConflict
  | MergeFieldConflict
  | MergePlacementConflict
  | MergeOrderConflict;

export interface MergeChange {
  id: string;
  kind: 'add' | 'delete' | 'field' | 'order';
  source: MergeSide | 'both';
  label: string;
  entityType?: MergeEntityType;
  entityId?: string;
  local?: unknown;
  draft?: unknown;
}

export interface MergeResult {
  project: Project;
  conflicts: MergeConflict[];
  changes: MergeChange[];
  warnings: string[];
}

export type LineDiffType = 'same' | 'del' | 'add';

export interface LineDiffEntry {
  type: LineDiffType;
  text: string;
}

const TYPE_LABEL: Record<MergeEntityType, string> = {
  page: '页面',
  axis: '时间轴',
  node: '节点',
  asset: '素材',
};

const FIELD_LABEL: Record<string, string> = {
  title: '标题',
  body: '正文',
  time: '时刻',
  color: '标记色',
  media: '媒体',
  links: '链接',
  name: '名称',
  mime: '类型',
  mode: '保存方式',
  path: '路径',
  file: '包内文件',
};

const NODE_FIELDS = ['title', 'body', 'time', 'color', 'media', 'links'] as const;
const ASSET_FIELDS = ['name', 'mime', 'mode', 'path', 'file'] as const;
const TITLE_FIELDS = ['title'] as const;
const ENTITY_TYPES: readonly MergeEntityType[] = ['page', 'axis', 'node', 'asset'];
const PLACED_TYPES: readonly ('page' | 'axis' | 'node')[] = ['page', 'axis', 'node'];

function cloneValue<T>(value: T): T {
  if (value === undefined || value === null || typeof value !== 'object') {
    return value;
  }
  return structuredClone(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!hasOwn(b, key)) return false;
    if (!deepEqual(a[key], b[key])) return false;
  }
  return true;
}

function equalStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function equalMediaArray(a: readonly MediaRef[], b: readonly MediaRef[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (!x || !y || x.asset !== y.asset || x.caption !== y.caption) return false;
  }
  return true;
}

function equalLinkArray(a: readonly LinkRef[], b: readonly LinkRef[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (!x || !y || x.type !== y.type || x.target !== y.target || x.label !== y.label) {
      return false;
    }
  }
  return true;
}

/**
 * 判断两份项目内容是否等价。
 * 忽略 meta.createdAt、meta.updatedAt 与 viewState 浏览状态，
 * 只比较 meta.title、assets、pages、nodes 的实际内容与顺序。
 */
export function eqProject(a: ProjectContent | null | undefined, b: ProjectContent | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;

  if (a.meta.title !== b.meta.title) return false;

  // Assets（字典键顺序无关）
  const assetKeysA = Object.keys(a.assets);
  const assetKeysB = Object.keys(b.assets);
  if (assetKeysA.length !== assetKeysB.length) return false;
  for (const id of assetKeysA) {
    if (!hasOwn(b.assets, id)) return false;
    const aa = a.assets[id];
    const ab = b.assets[id];
    if (!aa || !ab) return false;
    if (
      aa.name !== ab.name ||
      aa.mime !== ab.mime ||
      aa.mode !== ab.mode ||
      aa.path !== ab.path ||
      aa.file !== ab.file
    ) {
      return false;
    }
  }

  // Pages & Axes（顺序敏感）
  if (a.pages.length !== b.pages.length) return false;
  for (let pi = 0; pi < a.pages.length; pi++) {
    const pa = a.pages[pi];
    const pb = b.pages[pi];
    if (!pa || !pb) return false;
    if (pa.id !== pb.id || pa.title !== pb.title) return false;
    if (!equalStringArray(pa.unfiled, pb.unfiled)) return false;
    if (pa.axes.length !== pb.axes.length) return false;
    for (let ai = 0; ai < pa.axes.length; ai++) {
      const xa = pa.axes[ai];
      const xb = pb.axes[ai];
      if (!xa || !xb) return false;
      if (xa.id !== xb.id || xa.title !== xb.title) return false;
      if (!equalStringArray(xa.nodes, xb.nodes)) return false;
    }
  }

  // Nodes（字典键顺序无关；children/media/links 顺序敏感；忽略折叠等浏览态）
  const nodeKeysA = Object.keys(a.nodes);
  const nodeKeysB = Object.keys(b.nodes);
  if (nodeKeysA.length !== nodeKeysB.length) return false;
  for (const id of nodeKeysA) {
    if (!hasOwn(b.nodes, id)) return false;
    const na = a.nodes[id];
    const nb = b.nodes[id];
    if (!na || !nb) return false;
    if (
      na.id !== nb.id ||
      na.title !== nb.title ||
      na.body !== nb.body ||
      na.time !== nb.time ||
      na.color !== nb.color
    ) {
      return false;
    }
    if (!equalMediaArray(na.media, nb.media)) return false;
    if (!equalLinkArray(na.links, nb.links)) return false;
    if (!equalStringArray(na.children, nb.children)) return false;
  }

  return true;
}

/**
 * 构建项目实体、容器列表与节点归属位置索引。
 */
export function indexProject(project: ProjectContent | null | undefined): ProjectIndex {
  const idx: ProjectIndex = {
    pages: {},
    axes: {},
    nodes: {},
    assets: {},
    containers: {},
    placements: {},
  };
  if (!project) return idx;

  const pageIds: string[] = [];
  for (let pi = 0; pi < project.pages.length; pi++) {
    const pg = project.pages[pi];
    if (!pg) continue;
    setOwn(idx.pages, pg.id, pg);
    pageIds.push(pg.id);
    setOwn(idx.placements, pg.id, { container: 'pages', index: pi });

    const axisIds: string[] = [];
    for (let ai = 0; ai < pg.axes.length; ai++) {
      const ax = pg.axes[ai];
      if (!ax) continue;
      setOwn(idx.axes, ax.id, ax);
      axisIds.push(ax.id);
      setOwn(idx.placements, ax.id, { container: `page:${pg.id}:axes`, index: ai });

      const axNodes = ax.nodes.slice();
      setOwn(idx.containers, `axis:${ax.id}:nodes`, axNodes);
      for (let ni = 0; ni < axNodes.length; ni++) {
        const nid = axNodes[ni];
        if (nid) setOwn(idx.placements, nid, { container: `axis:${ax.id}:nodes`, index: ni });
      }
    }
    setOwn(idx.containers, `page:${pg.id}:axes`, axisIds);

    const unfiled = pg.unfiled.slice();
    setOwn(idx.containers, `page:${pg.id}:unfiled`, unfiled);
    for (let ni = 0; ni < unfiled.length; ni++) {
      const nid = unfiled[ni];
      if (nid) setOwn(idx.placements, nid, { container: `page:${pg.id}:unfiled`, index: ni });
    }
  }
  setOwn(idx.containers, 'pages', pageIds);

  for (const id of Object.keys(project.nodes)) {
    const node = project.nodes[id];
    if (!node) continue;
    setOwn(idx.nodes, id, node);
    const children = node.children.slice();
    setOwn(idx.containers, `node:${id}:children`, children);
    for (let ci = 0; ci < children.length; ci++) {
      const cid = children[ci];
      if (cid) setOwn(idx.placements, cid, { container: `node:${id}:children`, index: ci });
    }
  }

  for (const id of Object.keys(project.assets)) {
    const asset = project.assets[id];
    if (!asset) continue;
    setOwn(idx.assets, id, asset);
  }

  return idx;
}

function getEntityMap(idx: ProjectIndex, type: MergeEntityType): Record<string, unknown> {
  if (type === 'page') return idx.pages;
  if (type === 'axis') return idx.axes;
  if (type === 'node') return idx.nodes;
  return idx.assets;
}

function hasEntity(idx: ProjectIndex, type: MergeEntityType, id: string): boolean {
  return hasOwn(getEntityMap(idx, type), id);
}

/** 显式栈计算节点子树签名（带环保护，不含顶层节点在父列表中的下标） */
function nodeSignatureObj(idx: ProjectIndex, rootId: string): unknown {
  if (!hasOwn(idx.nodes, rootId)) return null;

  type Frame = { id: string; expanded: boolean };
  const resultMap = new Map<string, unknown>();
  const active = new Set<string>();
  const stack: Frame[] = [{ id: rootId, expanded: false }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (resultMap.has(frame.id)) continue;
    const node = hasOwn(idx.nodes, frame.id) ? idx.nodes[frame.id] : undefined;
    if (!node) {
      resultMap.set(frame.id, null);
      continue;
    }

    if (!frame.expanded) {
      if (active.has(frame.id)) {
        resultMap.set(frame.id, { cycle: frame.id });
        continue;
      }
      active.add(frame.id);
      stack.push({ id: frame.id, expanded: true });
      for (let i = node.children.length - 1; i >= 0; i--) {
        const cid = node.children[i];
        if (cid && !resultMap.has(cid) && !active.has(cid)) {
          stack.push({ id: cid, expanded: false });
        }
      }
    } else {
      active.delete(frame.id);
      const container = hasOwn(idx.placements, frame.id)
        ? (idx.placements[frame.id]?.container ?? null)
        : null;
      const childrenSigs = node.children.map((cid) =>
        resultMap.has(cid) ? resultMap.get(cid) : { cycle: cid }
      );
      resultMap.set(frame.id, {
        title: node.title,
        body: node.body,
        time: node.time,
        color: node.color,
        media: node.media,
        links: node.links,
        container,
        children: childrenSigs,
      });
    }
  }

  return resultMap.get(rootId) ?? null;
}

function axisSignatureObj(idx: ProjectIndex, axisId: string): unknown {
  if (!hasOwn(idx.axes, axisId)) return null;
  const axis = idx.axes[axisId]!;
  const container = hasOwn(idx.placements, axisId)
    ? (idx.placements[axisId]?.container ?? null)
    : null;
  return {
    title: axis.title,
    container,
    nodes: axis.nodes.map((nid) => nodeSignatureObj(idx, nid)),
  };
}

function entitySignature(type: MergeEntityType, id: string, idx: ProjectIndex): string {
  if (type === 'node') {
    return JSON.stringify(nodeSignatureObj(idx, id));
  }
  if (type === 'axis') {
    return JSON.stringify(axisSignatureObj(idx, id));
  }
  if (type === 'page') {
    if (!hasOwn(idx.pages, id)) return '';
    const page = idx.pages[id]!;
    return JSON.stringify({
      title: page.title,
      axes: page.axes.map((ax) => axisSignatureObj(idx, ax.id)),
      unfiled: page.unfiled.map((nid) => nodeSignatureObj(idx, nid)),
    });
  }
  const asset = hasOwn(idx.assets, id) ? idx.assets[id] : undefined;
  if (!asset) return '';
  return JSON.stringify({
    name: asset.name,
    mime: asset.mime,
    mode: asset.mode,
    path: asset.path,
    file: asset.file,
  });
}

function choiceOf(choices: MergeChoices, id: string): MergeSide {
  return hasOwn(choices, id) && choices[id] === 'draft' ? 'draft' : 'local';
}

function itemTypeOfContainer(key: string): 'page' | 'axis' | 'node' {
  if (key === 'pages') return 'page';
  if (key.endsWith(':axes')) return 'axis';
  return 'node';
}

function ownerOfContainer(key: string): { type: 'page' | 'axis' | 'node'; id: string } | null {
  let m = /^page:(.+):(?:axes|unfiled)$/.exec(key);
  if (m?.[1]) return { type: 'page', id: m[1] };
  m = /^axis:(.+):nodes$/.exec(key);
  if (m?.[1]) return { type: 'axis', id: m[1] };
  m = /^node:(.+):children$/.exec(key);
  if (m?.[1]) return { type: 'node', id: m[1] };
  return null;
}

/**
 * 消除重复挂载、悬空引用、循环引用与孤儿节点（显式栈），
 * 确保每个 kept 节点只出现在一个位置且所有节点都可从页面时间轴或未归类区到达。
 */
function repairTreeStructure(
  pages: Page[],
  nodes: Record<string, TimelineNode>,
  warnings: string[]
): void {
  // 1. 确保至少有一页，且每页至少有一条时间轴
  const usedPageIds = new Set<string>();
  const uniquePages: Page[] = [];
  for (const pg of pages) {
    if (usedPageIds.has(pg.id)) continue;
    usedPageIds.add(pg.id);
    uniquePages.push(pg);
  }
  if (uniquePages.length === 0) {
    const fallback = emptyProject();
    uniquePages.push(...fallback.pages);
    warnings.push('合并后没有任何页面，已自动补一个空页面');
  }
  pages.splice(0, pages.length, ...uniquePages);

  const usedAxisIds = new Set<string>();
  for (const pg of pages) {
    const uniqueAxes: Axis[] = [];
    for (const ax of pg.axes) {
      if (usedAxisIds.has(ax.id)) continue;
      usedAxisIds.add(ax.id);
      uniqueAxes.push(ax);
    }
    if (uniqueAxes.length === 0) {
      let fallbackAxisId = uid('ax');
      while (usedAxisIds.has(fallbackAxisId)) fallbackAxisId = uid('ax');
      usedAxisIds.add(fallbackAxisId);
      uniqueAxes.push({ id: fallbackAxisId, title: '主时间轴', nodes: [] });
      warnings.push(`页面「${pg.title || '未命名'}」合并后没有时间轴，已自动补一条主时间轴`);
    }
    pg.axes = uniqueAxes;
  }

  // 2. 所有节点引用去重并剔除不存在的 ID（保证每个节点入度 <= 1）
  const claimed = new Set<string>();
  const dedupeList = (list: string[]): string[] => {
    const out: string[] = [];
    for (const id of list) {
      if (!id || !hasOwn(nodes, id) || claimed.has(id)) continue;
      claimed.add(id);
      out.push(id);
    }
    return out;
  };

  for (const pg of pages) {
    for (const ax of pg.axes) {
      ax.nodes = dedupeList(ax.nodes);
    }
    pg.unfiled = dedupeList(pg.unfiled);
  }
  const allNodeIds = Object.keys(nodes);
  for (const id of allNodeIds) {
    const node = nodes[id];
    if (!node) continue;
    node.children = node.children.filter((cid) => {
      if (!cid || cid === id || !hasOwn(nodes, cid) || claimed.has(cid)) return false;
      claimed.add(cid);
      return true;
    });
  }

  // 3. 显式栈遍历可达节点
  const visited = new Set<string>();
  const visitFrom = (roots: readonly string[]): void => {
    const stack: string[] = [];
    for (let i = roots.length - 1; i >= 0; i--) {
      const r = roots[i];
      if (r) stack.push(r);
    }
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (visited.has(id) || !hasOwn(nodes, id)) continue;
      visited.add(id);
      const node = nodes[id]!;
      for (let i = node.children.length - 1; i >= 0; i--) {
        const cid = node.children[i];
        if (cid && !visited.has(cid)) stack.push(cid);
      }
    }
  };

  for (const pg of pages) {
    for (const ax of pg.axes) {
      visitFrom(ax.nodes);
    }
    visitFrom(pg.unfiled);
  }

  // 4. 恢复孤儿节点并断开并发移动产生的独立环（因入度 <= 1，每断开一条边必将环转为树）
  const firstPage = pages[0]!;
  if (visited.size < allNodeIds.length) {
    const parentOf = new Map<string, string>();
    for (const id of allNodeIds) {
      if (visited.has(id)) continue;
      const node = nodes[id];
      if (!node) continue;
      for (const cid of node.children) {
        if (!visited.has(cid)) parentOf.set(cid, id);
      }
    }

    // 先处理入度为 0 的孤儿树根
    const orphanRoots: string[] = [];
    for (const id of allNodeIds) {
      if (!visited.has(id) && !parentOf.has(id)) {
        orphanRoots.push(id);
      }
    }
    if (orphanRoots.length > 0) {
      firstPage.unfiled.push(...orphanRoots);
      visitFrom(orphanRoots);
    }

    // 剩余未访问节点必然位于孤立环中：每次摘除一个节点与其父节点的连边并挂载到首页未归类区
    while (visited.size < allNodeIds.length) {
      const cycleNodeId = allNodeIds.find((id) => !visited.has(id));
      if (!cycleNodeId) break;
      const parentId = parentOf.get(cycleNodeId);
      if (parentId && hasOwn(nodes, parentId)) {
        nodes[parentId]!.children = nodes[parentId]!.children.filter((cid) => cid !== cycleNodeId);
      }
      parentOf.delete(cycleNodeId);
      firstPage.unfiled.push(cycleNodeId);
      visitFrom([cycleNodeId]);
      const title = nodes[cycleNodeId]?.title || '（无标题）';
      warnings.push(
        `合并时检测到循环引用，已将节点「${title}」移至「${firstPage.title}」的未归类区`
      );
    }
  }
}

/**
 * 三方结构合并（纯数据逻辑，不依赖 DOM / 文件系统）。
 *
 * 冲突 ID 规则：
 * - 项目标题：`project:meta:title`
 * - 实体字段：`page:<id>:title`、`axis:<id>:title`、`node:<id>:<field>`、`asset:<id>:<field>`
 * - 删改冲突：`delete:<type>:<id>`（含子树签名比较）
 * - 跨容器移动：`place:<type>:<id>`
 * - 同容器顺序：`order:<containerKey>`
 */
export function mergeProjects(
  base: Project | null,
  local: Project,
  draft: Project,
  choices: MergeChoices = {}
): MergeResult {
  const B = indexProject(base);
  const L = indexProject(local);
  const D = indexProject(draft);
  const conflicts: MergeConflict[] = [];
  const changes: MergeChange[] = [];

  const kept: Record<MergeEntityType, Record<string, boolean>> = {
    page: {},
    axis: {},
    node: {},
    asset: {},
  };

  const nameOf = (type: MergeEntityType, id: string): string => {
    const entity =
      (hasEntity(D, type, id) ? getEntityMap(D, type)[id] : undefined) ??
      (hasEntity(L, type, id) ? getEntityMap(L, type)[id] : undefined) ??
      (hasEntity(B, type, id) ? getEntityMap(B, type)[id] : undefined);
    if (!entity || !isPlainObject(entity)) return id;
    if (type === 'node') return (typeof entity.title === 'string' && entity.title) || '（无标题）';
    if (type === 'page' || type === 'axis') {
      return (typeof entity.title === 'string' && entity.title) || '（未命名）';
    }
    return (typeof entity.name === 'string' && entity.name) || id;
  };

  const labelOf = (type: MergeEntityType, id: string): string =>
    `${TYPE_LABEL[type]}「${nameOf(type, id)}」`;

  const containerName = (key: string | null): string => {
    if (!key) return '（无）';
    if (key === 'pages') return '页面列表';
    let m = /^page:(.+):axes$/.exec(key);
    if (m?.[1]) return `页面「${nameOf('page', m[1])}」的时间轴`;
    m = /^page:(.+):unfiled$/.exec(key);
    if (m?.[1]) return `页面「${nameOf('page', m[1])}」的未归类区`;
    m = /^axis:(.+):nodes$/.exec(key);
    if (m?.[1]) return `时间轴「${nameOf('axis', m[1])}」`;
    m = /^node:(.+):children$/.exec(key);
    if (m?.[1]) return `节点「${nameOf('node', m[1])}」的子节点`;
    return key;
  };

  /* ---------------- 1. 实体存在性与删改冲突 ---------------- */
  for (const type of ENTITY_TYPES) {
    const allIds = new Set<string>();
    for (const idx of [B, L, D]) {
      for (const id of Object.keys(getEntityMap(idx, type))) {
        allIds.add(id);
      }
    }
    for (const id of allIds) {
      const eb = hasEntity(B, type, id);
      const el = hasEntity(L, type, id);
      const ed = hasEntity(D, type, id);

      if (el && ed) {
        setOwn(kept[type], id, true);
        continue;
      }
      if (!el && !ed) continue;

      if (!eb) {
        setOwn(kept[type], id, true);
        changes.push({
          id: `add:${type}:${id}`,
          kind: 'add',
          source: el ? 'local' : 'draft',
          label: `${labelOf(type, id)}为${el ? '本地' : '草稿'}新增，自动并入`,
          entityType: type,
          entityId: id,
        });
        continue;
      }

      const survivorIdx = el ? L : D;
      const modified = entitySignature(type, id, survivorIdx) !== entitySignature(type, id, B);
      if (!modified) {
        changes.push({
          id: `del:${type}:${id}`,
          kind: 'delete',
          source: el ? 'draft' : 'local',
          label: `${labelOf(type, id)}被${el ? '草稿' : '本地'}删除，自动采用`,
          entityType: type,
          entityId: id,
        });
        continue;
      }

      const cid = `delete:${type}:${id}`;
      const choice = choiceOf(choices, cid);
      const keep = choice === 'local' ? el : ed;
      setOwn(kept[type], id, keep);
      conflicts.push({
        id: cid,
        kind: 'delete',
        entityType: type,
        entityId: id,
        label:
          `${el ? '草稿删除了' : '本地删除了'}${labelOf(type, id)}` +
          `${el ? '，但本地有修改' : '，但草稿有修改'}`,
        localExists: el,
        draftExists: ed,
        localName: el ? labelOf(type, id) : '（已删除）',
        draftName: ed ? labelOf(type, id) : '（已删除）',
      });
    }
  }

  /* ---------------- 2. 字段合并 ---------------- */
  const mergeField = <T>(
    type: MergeFieldEntityType,
    id: string,
    field: string,
    label: string,
    baseVal: T | undefined,
    localVal: T,
    draftVal: T
  ): T => {
    if (deepEqual(localVal, draftVal)) return cloneValue(localVal);
    if (base !== null && deepEqual(localVal, baseVal)) {
      changes.push({
        id: `field:${type}:${id}:${field}`,
        kind: 'field',
        source: 'draft',
        label: `${label}采用草稿的修改`,
        local: cloneValue(localVal),
        draft: cloneValue(draftVal),
      });
      return cloneValue(draftVal);
    }
    if (base !== null && deepEqual(draftVal, baseVal)) {
      changes.push({
        id: `field:${type}:${id}:${field}`,
        kind: 'field',
        source: 'local',
        label: `${label}采用本地的修改`,
        local: cloneValue(localVal),
        draft: cloneValue(draftVal),
      });
      return cloneValue(localVal);
    }
    const cid = `${type}:${id}:${field}`;
    conflicts.push({
      id: cid,
      kind: 'field',
      entityType: type,
      entityId: id,
      field,
      label,
      base: cloneValue(baseVal),
      local: cloneValue(localVal),
      draft: cloneValue(draftVal),
    });
    return cloneValue(choiceOf(choices, cid) === 'draft' ? draftVal : localVal);
  };

  const mergeEntityFields = (
    type: MergeEntityType,
    id: string,
    fields: readonly string[]
  ): Record<string, unknown> => {
    const b = hasEntity(B, type, id) ? (getEntityMap(B, type)[id] as Record<string, unknown>) : null;
    const l = hasEntity(L, type, id) ? (getEntityMap(L, type)[id] as Record<string, unknown>) : null;
    const d = hasEntity(D, type, id) ? (getEntityMap(D, type)[id] as Record<string, unknown>) : null;
    const out: Record<string, unknown> = {};
    if (!l || !d) {
      const only = l ?? d;
      if (only) {
        for (const f of fields) {
          setOwn(out, f, cloneValue(only[f]));
        }
      }
      return out;
    }
    for (const f of fields) {
      const label = `${labelOf(type, id)} · ${FIELD_LABEL[f] ?? f}`;
      setOwn(out, f, mergeField(type, id, f, label, b ? b[f] : undefined, l[f], d[f]));
    }
    return out;
  };

  const projectTitle = mergeField(
    'project',
    'meta',
    'title',
    '项目标题',
    base ? base.meta.title : undefined,
    local.meta.title,
    draft.meta.title
  );

  const pageFields: Record<string, Record<string, unknown>> = {};
  for (const id of Object.keys(kept.page)) {
    if (!kept.page[id]) continue;
    setOwn(pageFields, id, mergeEntityFields('page', id, TITLE_FIELDS));
  }
  const axisFields: Record<string, Record<string, unknown>> = {};
  for (const id of Object.keys(kept.axis)) {
    if (!kept.axis[id]) continue;
    setOwn(axisFields, id, mergeEntityFields('axis', id, TITLE_FIELDS));
  }
  const nodeFields: Record<string, Record<string, unknown>> = {};
  for (const id of Object.keys(kept.node)) {
    if (!kept.node[id]) continue;
    setOwn(nodeFields, id, mergeEntityFields('node', id, NODE_FIELDS));
  }
  const assetFields: Record<string, Record<string, unknown>> = {};
  for (const id of Object.keys(kept.asset)) {
    if (!kept.asset[id]) continue;
    setOwn(assetFields, id, mergeEntityFields('asset', id, ASSET_FIELDS));
  }

  /* ---------------- 3. 归属位置合并 ---------------- */
  const resolvedContainer: Record<'page' | 'axis' | 'node', Record<string, string | null>> = {
    page: {},
    axis: {},
    node: {},
  };

  for (const type of PLACED_TYPES) {
    for (const id of Object.keys(kept[type])) {
      if (!kept[type][id]) continue;
      const el = hasEntity(L, type, id);
      const ed = hasEntity(D, type, id);
      if (el && ed) {
        const pb = hasOwn(B.placements, id) ? (B.placements[id]?.container ?? null) : null;
        const pl = hasOwn(L.placements, id) ? (L.placements[id]?.container ?? null) : null;
        const pd = hasOwn(D.placements, id) ? (D.placements[id]?.container ?? null) : null;
        if (pl === pd) {
          setOwn(resolvedContainer[type], id, pl);
          continue;
        }
        if (pb !== null && pl === pb) {
          setOwn(resolvedContainer[type], id, pd);
          continue;
        }
        if (pb !== null && pd === pb) {
          setOwn(resolvedContainer[type], id, pl);
          continue;
        }
        const cid = `place:${type}:${id}`;
        conflicts.push({
          id: cid,
          kind: 'placement',
          entityType: type,
          entityId: id,
          label: `${labelOf(type, id)}的位置`,
          base: pb,
          local: pl,
          draft: pd,
          localName: containerName(pl),
          draftName: containerName(pd),
        });
        setOwn(resolvedContainer[type], id, choiceOf(choices, cid) === 'draft' ? pd : pl);
      } else {
        const one = el ? L : D;
        const container = hasOwn(one.placements, id) ? (one.placements[id]?.container ?? null) : null;
        setOwn(resolvedContainer[type], id, container);
      }
    }
  }

  /* ---------------- 4. 同容器顺序列表合并 ---------------- */
  const containerLabel = (key: string): string => {
    if (key === 'pages') return '页面顺序';
    let m = /^page:(.+):axes$/.exec(key);
    if (m?.[1]) {
      const title =
        (hasOwn(pageFields, m[1]) && typeof pageFields[m[1]]?.title === 'string'
          ? (pageFields[m[1]]!.title as string)
          : '') || nameOf('page', m[1]);
      return `时间轴顺序 · 页面「${title}」`;
    }
    m = /^axis:(.+):nodes$/.exec(key);
    if (m?.[1]) {
      const title =
        (hasOwn(axisFields, m[1]) && typeof axisFields[m[1]]?.title === 'string'
          ? (axisFields[m[1]]!.title as string)
          : '') || nameOf('axis', m[1]);
      return `节点顺序 · 时间轴「${title}」`;
    }
    m = /^page:(.+):unfiled$/.exec(key);
    if (m?.[1]) {
      const title =
        (hasOwn(pageFields, m[1]) && typeof pageFields[m[1]]?.title === 'string'
          ? (pageFields[m[1]]!.title as string)
          : '') || nameOf('page', m[1]);
      return `未归类节点顺序 · 页面「${title}」`;
    }
    m = /^node:(.+):children$/.exec(key);
    if (m?.[1]) {
      const title =
        (hasOwn(nodeFields, m[1]) && typeof nodeFields[m[1]]?.title === 'string'
          ? (nodeFields[m[1]]!.title as string)
          : '') || nameOf('node', m[1]);
      return `子节点顺序 · 节点「${title}」`;
    }
    return key;
  };

  const isKept = (type: 'page' | 'axis' | 'node', id: string): boolean =>
    Boolean(hasOwn(kept[type], id) && kept[type][id]);

  const listFor = (sideIdx: ProjectIndex, otherIdx: ProjectIndex, key: string): string[] => {
    const owner = ownerOfContainer(key);
    const itemType = itemTypeOfContainer(key);
    const resolved = resolvedContainer[itemType];
    let raw: string[];
    if (owner && !hasEntity(sideIdx, owner.type, owner.id)) {
      if (!isKept(owner.type, owner.id)) return [];
      const source = hasEntity(B, owner.type, owner.id) ? B : otherIdx;
      raw = hasOwn(source.containers, key) ? (source.containers[key] ?? []) : [];
    } else {
      raw = hasOwn(sideIdx.containers, key) ? (sideIdx.containers[key] ?? []) : [];
    }
    return raw.filter((id) => isKept(itemType, id) && hasOwn(resolved, id) && resolved[id] === key);
  };

  const restoreDeleted = (
    sideIdx: ProjectIndex,
    baseRaw: readonly string[],
    sideList: readonly string[],
    itemType: 'page' | 'axis' | 'node'
  ): string[] => {
    const arr = sideList.slice();
    for (let basePos = 0; basePos < baseRaw.length; basePos++) {
      const id = baseRaw[basePos]!;
      if (!isKept(itemType, id)) continue;
      if (hasEntity(sideIdx, itemType, id)) continue;
      if (arr.includes(id)) continue;
      let at = -1;
      for (let i = basePos - 1; i >= 0; i--) {
        const prev = baseRaw[i];
        if (!prev) continue;
        const p = arr.indexOf(prev);
        if (p >= 0) {
          at = p + 1;
          break;
        }
      }
      if (at < 0) {
        for (let j = basePos + 1; j < baseRaw.length; j++) {
          const next = baseRaw[j];
          if (!next) continue;
          const n = arr.indexOf(next);
          if (n >= 0) {
            at = n;
            break;
          }
        }
      }
      if (at < 0) at = arr.length;
      arr.splice(at, 0, id);
    }
    return arr;
  };

  const mergeList = (
    key: string,
    baseList: readonly string[],
    localList: readonly string[],
    draftList: readonly string[]
  ): string[] => {
    if (equalStringArray(localList, draftList)) return localList.slice();
    if (base !== null && equalStringArray(localList, baseList)) return draftList.slice();
    if (base !== null && equalStringArray(draftList, baseList)) return localList.slice();

    const itemType = itemTypeOfContainer(key);

    // 无共同基准：若双边共有项的相对顺序不同，产生顺序冲突
    if (base === null) {
      const localSet = new Set(localList);
      const draftSet = new Set(draftList);
      const commonL = localList.filter((id) => draftSet.has(id));
      const commonD = draftList.filter((id) => localSet.has(id));
      let final: string[];
      if (!equalStringArray(commonL, commonD)) {
        const cid = `order:${key}`;
        conflicts.push({
          id: cid,
          kind: 'order',
          container: key,
          label: containerLabel(key),
          base: [],
          local: commonL.slice(),
          draft: commonD.slice(),
          localNames: commonL.map((id) => nameOf(itemType, id)),
          draftNames: commonD.map((id) => nameOf(itemType, id)),
        });
        final = (choiceOf(choices, cid) === 'draft' ? commonD : commonL).slice();
      } else {
        final = commonL.slice();
      }
      const insertAddsNoBase = (sideList: readonly string[]): void => {
        for (let pos = 0; pos < sideList.length; pos++) {
          const id = sideList[pos]!;
          if (final.includes(id)) continue;
          let at = -1;
          for (let i = pos - 1; i >= 0; i--) {
            const prev = sideList[i];
            if (!prev) continue;
            const p = final.indexOf(prev);
            if (p >= 0) {
              at = p + 1;
              break;
            }
          }
          if (at < 0) at = 0;
          final.splice(at, 0, id);
        }
      };
      insertAddsNoBase(localList);
      insertAddsNoBase(draftList);
      return final;
    }

    const baseSet = new Set(baseList);
    const survivorsL = localList.filter((id) => baseSet.has(id));
    const survivorsD = draftList.filter((id) => baseSet.has(id));
    const localReordered = !equalStringArray(survivorsL, baseList);
    const draftReordered = !equalStringArray(survivorsD, baseList);

    let ordered = baseList.slice();
    if (localReordered && draftReordered) {
      if (!equalStringArray(survivorsL, survivorsD)) {
        const cid = `order:${key}`;
        conflicts.push({
          id: cid,
          kind: 'order',
          container: key,
          label: containerLabel(key),
          base: baseList.slice(),
          local: survivorsL.slice(),
          draft: survivorsD.slice(),
          localNames: survivorsL.map((id) => nameOf(itemType, id)),
          draftNames: survivorsD.map((id) => nameOf(itemType, id)),
        });
        ordered = (choiceOf(choices, cid) === 'draft' ? survivorsD : survivorsL).slice();
      } else {
        ordered = survivorsL.slice();
      }
    } else if (localReordered) {
      ordered = survivorsL.slice();
    } else if (draftReordered) {
      ordered = survivorsD.slice();
    }

    const final = ordered.slice();
    const insertAdds = (adds: readonly string[], sideList: readonly string[]): void => {
      for (const id of adds) {
        if (final.includes(id)) continue;
        const pos = sideList.indexOf(id);
        let at = -1;
        for (let i = pos - 1; i >= 0; i--) {
          const prev = sideList[i];
          if (!prev) continue;
          const p = final.indexOf(prev);
          if (p >= 0) {
            at = p + 1;
            break;
          }
        }
        if (at < 0) at = 0;
        final.splice(at, 0, id);
      }
    };

    insertAdds(
      localList.filter((id) => !baseSet.has(id)),
      localList
    );
    insertAdds(
      draftList.filter((id) => !baseSet.has(id)),
      draftList
    );

    if (!equalStringArray(final, localList) && !equalStringArray(final, draftList)) {
      changes.push({
        id: `order:${key}`,
        kind: 'order',
        source: 'both',
        label: `${containerLabel(key)}已自动合并`,
      });
    }
    return final;
  };

  const allContainerKeys = new Set<string>();
  for (const idx of [B, L, D]) {
    for (const key of Object.keys(idx.containers)) {
      allContainerKeys.add(key);
    }
  }

  const mergedLists: Record<string, string[]> = {};
  for (const key of allContainerKeys) {
    const owner = ownerOfContainer(key);
    if (owner && !isKept(owner.type, owner.id)) continue;
    const itemType = itemTypeOfContainer(key);
    const resolved = resolvedContainer[itemType];
    const baseRaw = (hasOwn(B.containers, key) ? (B.containers[key] ?? []) : []).filter(
      (id) => isKept(itemType, id) && hasOwn(resolved, id) && resolved[id] === key
    );
    const localList = restoreDeleted(L, baseRaw, listFor(L, D, key), itemType);
    const draftList = restoreDeleted(D, baseRaw, listFor(D, L, key), itemType);
    setOwn(mergedLists, key, mergeList(key, baseRaw, localList, draftList));
  }

  /* ---------------- 5. 组装 v4 项目 ---------------- */
  const nowIso = new Date().toISOString();
  const pages: Page[] = [];
  const pageIds = hasOwn(mergedLists, 'pages') ? (mergedLists.pages ?? []) : [];

  for (const pid of pageIds) {
    if (!isKept('page', pid)) continue;
    const axisKey = `page:${pid}:axes`;
    const axisIds = hasOwn(mergedLists, axisKey) ? (mergedLists[axisKey] ?? []) : [];
    const axes: Axis[] = [];
    for (const aid of axisIds) {
      if (!isKept('axis', aid)) continue;
      const aNodesKey = `axis:${aid}:nodes`;
      const aNodes = (hasOwn(mergedLists, aNodesKey) ? (mergedLists[aNodesKey] ?? []) : []).filter(
        (nid) => isKept('node', nid)
      );
      const af = hasOwn(axisFields, aid) ? axisFields[aid] : undefined;
      axes.push({
        id: aid,
        title: typeof af?.title === 'string' ? af.title : '',
        nodes: aNodes,
      });
    }
    const unfiledKey = `page:${pid}:unfiled`;
    const unfiled = (hasOwn(mergedLists, unfiledKey) ? (mergedLists[unfiledKey] ?? []) : []).filter(
      (nid) => isKept('node', nid)
    );
    const pf = hasOwn(pageFields, pid) ? pageFields[pid] : undefined;
    pages.push({
      id: pid,
      title: typeof pf?.title === 'string' ? pf.title : '',
      axes,
      unfiled,
    });
  }

  const nodes: Record<string, TimelineNode> = {};
  for (const nid of Object.keys(kept.node)) {
    if (!kept.node[nid]) continue;
    const nf = hasOwn(nodeFields, nid) ? nodeFields[nid] : undefined;
    const childKey = `node:${nid}:children`;
    const children = (hasOwn(mergedLists, childKey) ? (mergedLists[childKey] ?? []) : []).filter(
      (cid) => isKept('node', cid)
    );
    setOwn(nodes, nid, {
      id: nid,
      title: typeof nf?.title === 'string' ? nf.title : '',
      body: typeof nf?.body === 'string' ? nf.body : '',
      time: typeof nf?.time === 'string' ? nf.time : '',
      color: typeof nf?.color === 'string' ? nf.color : '',
      media: Array.isArray(nf?.media) ? cloneValue(nf.media as MediaRef[]) : [],
      links: Array.isArray(nf?.links) ? cloneValue(nf.links as LinkRef[]) : [],
      children,
    });
  }

  const assets: Record<string, Asset> = {};
  for (const aid of Object.keys(kept.asset)) {
    if (!kept.asset[aid]) continue;
    const af = hasOwn(assetFields, aid) ? assetFields[aid] : undefined;
    setOwn(assets, aid, {
      name: typeof af?.name === 'string' && af.name ? af.name : aid,
      mime: typeof af?.mime === 'string' ? af.mime : '',
      mode: af?.mode === 'path' ? 'path' : 'embed',
      path: typeof af?.path === 'string' ? af.path : '',
      file: typeof af?.file === 'string' ? af.file : '',
    });
  }

  /* ---------------- 6. 结构合法化、剪枝与规范化 ---------------- */
  const warnings: string[] = [];

  // 消除重复挂载、悬空引用、并发移动产生的环与孤儿节点，并兜底至少一页每页一轴
  repairTreeStructure(pages, nodes, warnings);

  // 只保留仍被节点引用的素材（与 store.serialize 剪枝一致）
  const usedAssets = new Set<string>();
  for (const nid of Object.keys(nodes)) {
    const node = nodes[nid];
    if (!node) continue;
    for (const m of node.media) {
      usedAssets.add(m.asset);
    }
  }
  for (const aid of Object.keys(assets)) {
    if (!usedAssets.has(aid)) {
      delete assets[aid];
    }
  }

  // 清理悬空或自引用链接
  const droppedLinks = pruneLinksInDraft({ pages, nodes });
  if (droppedLinks > 0) {
    warnings.push(`有 ${droppedLinks} 个链接指向不存在的目标，已丢弃`);
  }

  // viewState 优先保留 draft.viewState，并剔除已不存在的 activePage / collapsed 节点
  const draftView = draft.viewState;
  const localView = local.viewState;
  const view: ViewOrientation =
    draftView?.view === 'horizontal' || draftView?.view === 'vertical'
      ? draftView.view
      : localView?.view === 'horizontal'
        ? 'horizontal'
        : 'vertical';
  const connector = connectorStyle(draftView?.connector ?? localView?.connector);
  const firstPageId = pages[0]!.id;
  const activePage =
    draftView?.activePage && pages.some((p) => p.id === draftView.activePage)
      ? draftView.activePage
      : localView?.activePage && pages.some((p) => p.id === localView.activePage)
        ? localView.activePage
        : firstPageId;

  const collapsed: Record<string, boolean> = {};
  const sourceCollapsed = draftView?.collapsed ?? localView?.collapsed ?? {};
  for (const nid of Object.keys(sourceCollapsed)) {
    if (
      hasOwn(sourceCollapsed, nid) &&
      sourceCollapsed[nid] === true &&
      hasOwn(nodes, nid) &&
      nodes[nid]!.children.length > 0
    ) {
      setOwn(collapsed, nid, true);
    }
  }

  const viewState: ViewState = {
    view,
    activePage,
    connector,
    collapsed,
  };

  const assembled: Project = {
    format: FORMAT,
    version: VERSION,
    meta: {
      title: projectTitle,
      createdAt: local.meta.createdAt || draft.meta.createdAt || nowIso,
      updatedAt: nowIso,
    },
    viewState,
    assets,
    pages,
    nodes,
  };

  const checked = normalizeProject(assembled);
  return {
    project: checked.project,
    conflicts,
    changes,
    warnings: [...warnings, ...checked.warnings],
  };
}

/**
 * 行级文本差异对比（基于 diff 库的 diffLines）。
 * 返回适合界面渲染的 `{ type: 'same' | 'del' | 'add', text: string }[]`。
 */
export function lineDiff(localText: string, draftText: string): LineDiffEntry[] {
  const normA = String(localText ?? '').replace(/\r\n?/g, '\n');
  const normB = String(draftText ?? '').replace(/\r\n?/g, '\n');
  const parts = diffLines(normA, normB, { ignoreNewlineAtEof: true });
  const out: LineDiffEntry[] = [];

  for (const part of parts) {
    if (!part.value) continue;
    const type: LineDiffType = part.added ? 'add' : part.removed ? 'del' : 'same';
    const raw = part.value.endsWith('\n') ? part.value.slice(0, -1) : part.value;
    const lines = raw.split('\n');
    for (const text of lines) {
      out.push({ type, text });
    }
  }

  return out;
}
