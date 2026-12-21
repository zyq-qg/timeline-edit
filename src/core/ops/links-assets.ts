import { LINK_TYPES, MAX_EMBED_BYTES, type AssetMode, type LinkType } from '../constants.ts';
import { ext, guessMime, hasOwn, setOwn } from '../utils/format.ts';
import { uid } from '../utils/id.ts';
import { assetUsage, findAxis, findNode, locateNode } from '../model/tree.ts';
import type { Asset, LinkRef, ProjectContent } from '../model/types.ts';

export function linkIsValid(
  content: Pick<ProjectContent, 'pages' | 'nodes'>,
  link: Partial<LinkRef> | null | undefined,
  ownerNodeId?: string
): link is LinkRef {
  if (!link || typeof link !== 'object') return false;
  const type = link.type as LinkType;
  if (!(LINK_TYPES as readonly string[]).includes(type)) return false;
  const target = typeof link.target === 'string' ? link.target.trim() : '';
  if (!target) return false;

  if (type === 'node') {
    if (ownerNodeId && target === ownerNodeId) return false;
    return hasOwn(content.nodes, target);
  }
  if (type === 'axis') {
    return findAxis(content, target) !== null;
  }
  return true;
}

/** 清理全项目所有指向已删节点或已删时间轴的链接 */
export function pruneLinksInDraft(
  draft: Pick<ProjectContent, 'pages' | 'nodes'>,
  removedNodeIds?: ReadonlySet<string> | readonly string[] | null,
  removedAxisIds?: ReadonlySet<string> | readonly string[] | null
): number {
  const deadNodes =
    removedNodeIds instanceof Set
      ? removedNodeIds
      : new Set(removedNodeIds ?? []);
  const deadAxes =
    removedAxisIds instanceof Set
      ? removedAxisIds
      : new Set(removedAxisIds ?? []);

  let removedCount = 0;
  for (const id of Object.keys(draft.nodes)) {
    const node = draft.nodes[id];
    if (!node || node.links.length === 0) continue;
    const before = node.links.length;
    node.links = node.links.filter((link) => {
      if (link.type === 'node') {
        if (link.target === id || deadNodes.has(link.target) || !hasOwn(draft.nodes, link.target)) {
          return false;
        }
      } else if (link.type === 'axis') {
        if (deadAxes.has(link.target) || !findAxis(draft, link.target)) {
          return false;
        }
      }
      return true;
    });
    removedCount += before - node.links.length;
  }
  return removedCount;
}

export function describeLink(
  content: Pick<ProjectContent, 'pages' | 'nodes'>,
  link: LinkRef
): string {
  if (link.type === 'web') {
    return link.target.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  }
  if (link.type === 'file') {
    const parts = link.target.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || link.target;
  }
  if (link.type === 'node') {
    const node = findNode(content, link.target);
    return node ? node.title || '未命名节点' : '已失效的节点';
  }
  if (link.type === 'axis') {
    const found = findAxis(content, link.target);
    return found ? found.axis.title || '未命名时间轴' : '已失效的时间轴';
  }
  return link.target;
}

export function nodePath(
  content: Pick<ProjectContent, 'pages' | 'nodes'>,
  nodeId: string
): string {
  const names: string[] = [];
  let guard = 0;
  let current: string | null = nodeId;
  while (current && guard++ < 200) {
    const node = findNode(content, current);
    if (!node) break;
    names.unshift(node.title || '未命名节点');
    const loc = locateNode(content, current);
    current = loc ? loc.parentId : null;
  }
  return names.join(' › ');
}

export interface AddAssetInput {
  id?: string;
  name: string;
  mime?: string;
  mode?: AssetMode;
  path?: string;
  size?: number;
}

export interface AddAssetResult {
  id: string;
  overSize: boolean;
  reused: boolean;
  changed: boolean;
}

export function prepareAddAsset(
  content: ProjectContent,
  info: AddAssetInput,
  nodeId?: string | null
): AddAssetResult & { label: string } {
  const id = info.id || uid('as');
  const overSize = (info.size || 0) > MAX_EMBED_BYTES;
  const alreadyExists = hasOwn(content.assets, id);

  if (alreadyExists) {
    const node = nodeId ? findNode(content, nodeId) : null;
    const alreadyLinked = node ? node.media.some((m) => m.asset === id) : true;
    return {
      id,
      overSize,
      reused: true,
      changed: Boolean(node && !alreadyLinked),
      label: '引用已有素材',
    };
  }

  const mime = info.mime || guessMime(info.name);
  const label = /^image\//.test(mime) ? '添加图片' : '添加媒体';
  return {
    id,
    overSize,
    reused: false,
    changed: true,
    label,
  };
}

export function applyAddAsset(
  draft: ProjectContent,
  info: AddAssetInput,
  preparedId: string,
  nodeId?: string | null
): void {
  if (!hasOwn(draft.assets, preparedId)) {
    const name = info.name || preparedId;
    const mime = info.mime || guessMime(name);
    const mode: AssetMode = info.mode === 'path' ? 'path' : 'embed';
    const path = info.path || '';
    const file = mode === 'path' ? '' : `assets/${preparedId}.${ext(name) || 'bin'}`;
    const asset: Asset = { name, mime, mode, path, file };
    setOwn(draft.assets, preparedId, asset);
  }
  if (nodeId && hasOwn(draft.nodes, nodeId)) {
    const node = draft.nodes[nodeId]!;
    if (!node.media.some((m) => m.asset === preparedId)) {
      node.media.push({ asset: preparedId, caption: '' });
    }
  }
}

export function applyRemoveMedia(draft: ProjectContent, nodeId: string, index: number): boolean {
  const node = findNode(draft, nodeId);
  if (!node || index < 0 || index >= node.media.length) return false;
  const removed = node.media.splice(index, 1)[0];
  if (removed && assetUsage(draft, removed.asset) === 0) {
    delete draft.assets[removed.asset];
  }
  return true;
}

export function applyEmbedPathAssets(draft: ProjectContent, ids: readonly string[]): number {
  let count = 0;
  for (const id of ids) {
    if (!hasOwn(draft.assets, id)) continue;
    const asset = draft.assets[id]!;
    if (asset.mode !== 'path') continue;
    asset.mode = 'embed';
    asset.file = `assets/${id}.${ext(asset.name) || 'bin'}`;
    count++;
  }
  return count;
}
