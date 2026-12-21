import type { Axis, Page, ProjectContent, TimelineNode } from '../model/types.ts';
import { buildDocOrderMap, findNode, findPage } from '../model/tree.ts';
import { describeLink, nodePath } from '../ops/links-assets.ts';
import { hasOwn } from '../utils/format.ts';

export type SearchFieldLabel = '标题' | '时刻' | '正文' | '链接';
export type SearchScope = 'all' | 'page';

export interface SearchOptions {
  scope?: SearchScope;
}

export interface NodeMatchResult {
  fields: SearchFieldLabel[];
  score: number;
}

export interface SearchResult {
  nodeId: string;
  node: TimelineNode;
  page: Page;
  /** 所在时间轴；未归类区节点为 null */
  axis: Axis | null;
  fields: SearchFieldLabel[];
  score: number;
  /** 完整节点路径（复用 nodePath） */
  path: string;
  /** 用于列表展示的位置描述：页面 › 祖先（不含自身标题） */
  where: string;
}

type SearchContent = Pick<ProjectContent, 'pages' | 'nodes'>;

const MAX_TRAVERSAL_STEPS = 200_000;
const OTHER_PAGE_PENALTY = 1000;

/** 把查询拆成若干个小写关键词，空查询返回空数组 */
export function keywords(query: string): string[] {
  return String(query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/** 一段文字里是否包含某个小写关键词 */
function hasWord(text: string | null | undefined, word: string): boolean {
  return Boolean(text) && String(text).toLowerCase().includes(word);
}

/** 一个节点所有链接的可搜索文字拼在一起 */
function linkTextOf(content: SearchContent, node: TimelineNode): string {
  return node.links
    .map((link) => `${link.label} ${link.target} ${describeLink(content, link)}`)
    .join(' ');
}

/**
 * 计算单个节点的匹配情况。
 * 返回 null 表示未命中；否则返回 `{ fields, score }`。
 *
 * 多关键词跨字段 AND 匹配：每个关键词都必须在节点的某个字段里出现过，
 * 但不要求出现在同一字段。权重：标题 0、时刻 20、正文 40、链接 60。
 */
export function matchNode(
  content: SearchContent,
  node: TimelineNode,
  words: readonly string[]
): NodeMatchResult | null {
  if (words.length === 0) return null;

  const buckets: Array<{
    label: SearchFieldLabel;
    weight: number;
    text: string;
    hits: string[];
  }> = [
    { label: '标题', weight: 0, text: node.title, hits: [] },
    { label: '时刻', weight: 20, text: node.time, hits: [] },
    { label: '正文', weight: 40, text: node.body, hits: [] },
    { label: '链接', weight: 60, text: linkTextOf(content, node), hits: [] },
  ];

  for (const bucket of buckets) {
    bucket.hits = words.filter((word) => hasWord(bucket.text, word));
  }

  const covered = words.every((word) =>
    buckets.some((bucket) => bucket.hits.includes(word))
  );
  if (!covered) return null;

  const fields: SearchFieldLabel[] = [];
  let score = 0;
  for (const bucket of buckets) {
    if (bucket.hits.length === 0) continue;
    fields.push(bucket.label);
    score += bucket.weight;
  }

  return { fields, score };
}

/**
 * 正文命中时截取一段带关键词的上下文。
 */
export function excerpt(text: string, words: readonly string[]): string {
  if (!text) return '';
  const lower = text.toLowerCase();
  let at = -1;
  for (const word of words) {
    if (!word) continue;
    const found = lower.indexOf(word);
    if (found >= 0) {
      at = found;
      break;
    }
  }
  if (at < 0) return text.slice(0, 60);
  const start = Math.max(0, at - 20);
  const piece = text.slice(start, start + 70);
  return (start > 0 ? '…' : '') + piece + (start + 70 < text.length ? '…' : '');
}

/**
 * 在给定页面范围内搜索节点，返回按相关度和文档顺序排好的结果。
 * 显式栈遍历防止深层嵌套爆栈；包含各时间轴及未归类区节点（`axis: null`）。
 */
export function searchNodes(
  content: SearchContent,
  activePageId: string,
  query: string,
  opts?: SearchOptions
): SearchResult[] {
  const words = keywords(query);
  if (words.length === 0) return [];

  const scope: SearchScope = opts?.scope === 'page' ? 'page' : 'all';
  const pages: Page[] =
    scope === 'page'
      ? (() => {
          const p = findPage(content, activePageId);
          return p ? [p] : [];
        })()
      : content.pages;

  const found: SearchResult[] = [];
  const seen = new Set<string>();

  const scanRoots = (page: Page, axis: Axis | null, roots: readonly string[]): void => {
    const stack: string[] = [];
    for (let i = roots.length - 1; i >= 0; i--) {
      const rootId = roots[i];
      if (rootId) stack.push(rootId);
    }

    let steps = 0;
    while (stack.length > 0 && steps++ < MAX_TRAVERSAL_STEPS) {
      const id = stack.pop();
      if (!id || seen.has(id) || !hasOwn(content.nodes, id)) continue;
      seen.add(id);

      const node = findNode(content, id);
      if (!node) continue;

      const hit = matchNode(content, node, words);
      if (hit) {
        const path = nodePath(content, id);
        const ancestors = path ? path.split(' › ') : [];
        ancestors.pop();
        const whereParts =
          axis === null
            ? [page.title, '未归类', ...ancestors]
            : [page.title, ...ancestors];

        found.push({
          nodeId: id,
          node,
          page,
          axis,
          fields: hit.fields,
          score: hit.score + (page.id === activePageId ? 0 : OTHER_PAGE_PENALTY),
          path,
          where: whereParts.join(' › '),
        });
      }

      // 倒序压栈，保证同层按显示顺序出栈
      for (let i = node.children.length - 1; i >= 0; i--) {
        const childId = node.children[i];
        if (childId) stack.push(childId);
      }
    }
  };

  for (const page of pages) {
    for (const axis of page.axes) {
      scanRoots(page, axis, axis.nodes);
    }
    scanRoots(page, null, page.unfiled);
  }

  if (found.length > 1) {
    const orderMap = buildDocOrderMap(content);
    found.sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      const oa = orderMap.get(a.nodeId) ?? Number.MAX_SAFE_INTEGER;
      const ob = orderMap.get(b.nodeId) ?? Number.MAX_SAFE_INTEGER;
      return oa - ob;
    });
  }

  return found;
}
