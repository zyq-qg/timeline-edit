/* 低频压力、确定性模糊测试、极端规模安全边界与性能基线测试套件（R-01, R-02, R-06.2, R-09.1, R-12.2）。
 *   node tests/e2e/stress.ts
 *   node tests/e2e/stress.ts --section=fuzz,limits,perf
 *   node tests/run-all.ts --only=stress */

import assert from 'node:assert/strict';
import {
  BRANCH_COLORS,
  CONNECTOR_STYLES,
  FORMAT,
  UNDO_LIMIT,
  VERSION,
  createStore,
  hasOwn,
  normalizeProject,
  searchNodes,
  type LinkType,
  type Project,
  type TimelineStore,
} from '../../src/core/index.ts';
import { launch, type CdpPage } from '../harness/cdp.ts';
import {
  DIST_INDEX_URL,
  attachBrowser,
  createSuite,
  decodePng,
  makePng,
} from '../harness/helpers.ts';

/** 确定性伪随机数生成器（Mulberry32） */
function createRng(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (maxExclusive: number): number =>
    maxExclusive <= 0 ? 0 : Math.floor(next() * maxExclusive);
  const pick = <T>(list: readonly T[]): T | undefined =>
    list.length === 0 ? undefined : list[int(list.length)];
  const chance = (probability: number): boolean => next() < probability;
  return { next, int, pick, chance };
}

/** 校验核心层项目结构不变量（显式栈，支持超深树且绝不触发递归爆栈） */
function assertProjectInvariants(store: TimelineStore, label: string): void {
  const serialized = store.serialize();
  const parsed: unknown = JSON.parse(serialized);
  const { project, warnings } = normalizeProject(parsed);

  for (const w of warnings) {
    assert.ok(
      !/链接指向不存在|不在任何时间轴上/.test(w),
      `${label}：normalizeProject 产生了不应出现的修复警告：${w}`,
    );
  }

  assert.strictEqual(project.format, FORMAT, `${label}：format 必须为 ${FORMAT}`);
  assert.strictEqual(project.version, VERSION, `${label}：version 必须为 ${VERSION}`);
  assert.ok(project.pages.length >= 1, `${label}：项目至少应保留 1 个页面`);

  const seenPages = new Set<string>();
  const seenAxes = new Set<string>();
  const mounted = new Set<string>();

  const walkRoots = (roots: readonly string[]): void => {
    const stack: string[] = [];
    for (let i = roots.length - 1; i >= 0; i--) {
      const r = roots[i];
      if (r !== undefined) stack.push(r);
    }
    while (stack.length > 0) {
      const id = stack.pop()!;
      assert.ok(hasOwn(project.nodes, id), `${label}：挂载引用了不存在的节点 ${id}`);
      assert.ok(!mounted.has(id), `${label}：节点 ${id} 被重复挂载或形成环`);
      mounted.add(id);
      const node = project.nodes[id]!;
      for (let i = node.children.length - 1; i >= 0; i--) {
        const cid = node.children[i]!;
        stack.push(cid);
      }
    }
  };

  for (const page of project.pages) {
    assert.ok(!seenPages.has(page.id), `${label}：页面 ID 重复 ${page.id}`);
    seenPages.add(page.id);
    assert.ok(page.axes.length >= 1, `${label}：页面「${page.title}」至少应有 1 条时间轴`);
    for (const axis of page.axes) {
      assert.ok(!seenAxes.has(axis.id), `${label}：时间轴 ID 重复（含跨页）${axis.id}`);
      seenAxes.add(axis.id);
      walkRoots(axis.nodes);
    }
    walkRoots(page.unfiled);
  }

  const allNodeIds = Object.keys(project.nodes);
  assert.strictEqual(
    mounted.size,
    allNodeIds.length,
    `${label}：挂载节点数(${mounted.size})应等于节点表总数(${allNodeIds.length})，不得存在孤儿节点`,
  );

  for (const id of allNodeIds) {
    const node = project.nodes[id]!;
    for (const link of node.links) {
      if (link.type === 'node') {
        assert.notStrictEqual(link.target, id, `${label}：节点 ${id} 不应存在指向自身的链接`);
        assert.ok(
          hasOwn(project.nodes, link.target),
          `${label}：节点 ${id} 存在悬空节点链接 ${link.target}`,
        );
      } else if (link.type === 'axis') {
        assert.ok(
          seenAxes.has(link.target),
          `${label}：节点 ${id} 存在悬空时间轴链接 ${link.target}`,
        );
      }
    }
  }
}

/** 构造包含「3000 层单链深树 + 1500 兄弟宽树」的合法 v4 项目 JSON 字符串 */
function buildDeepAndWideProjectJson(deepDepth = 3000, wideCount = 1500): string {
  const now = '2026-12-25T00:00:00.000Z';
  const nodes: Record<string, {
    id: string;
    title: string;
    body: string;
    time: string;
    color: string;
    media: [];
    links: [];
    children: string[];
  }> = {};

  for (let i = 0; i < deepDepth; i++) {
    const id = `nd_deep_${i}`;
    nodes[id] = {
      id,
      title: `深层节点 ${i}`,
      body: i === deepDepth - 1 ? 'DEEP_LEAF_MARKER 深树最末叶' : '',
      time: '',
      color: '',
      media: [],
      links: [],
      children: i < deepDepth - 1 ? [`nd_deep_${i + 1}`] : [],
    };
  }

  const wideChildren: string[] = [];
  for (let i = 0; i < wideCount; i++) {
    const id = `nd_wide_${i}`;
    wideChildren.push(id);
    nodes[id] = {
      id,
      title: `宽树兄弟 ${i}`,
      body: i === wideCount - 1 ? 'WIDE_LAST_MARKER 宽树最末兄弟' : '',
      time: '',
      color: '',
      media: [],
      links: [],
      children: [],
    };
  }

  nodes.nd_wide_root = {
    id: 'nd_wide_root',
    title: '宽树根节点',
    body: '',
    time: '',
    color: '',
    media: [],
    links: [],
    children: wideChildren,
  };

  const project: Project = {
    format: FORMAT,
    version: VERSION,
    meta: { title: '极限规模测试', createdAt: now, updatedAt: now },
    viewState: {
      view: 'vertical',
      activePage: 'pg_limit',
      connector: 'curve',
      collapsed: {},
    },
    assets: {},
    pages: [
      {
        id: 'pg_limit',
        title: '页面一',
        axes: [
          { id: 'ax_deep', title: '深树轴', nodes: ['nd_deep_0'] },
          { id: 'ax_wide', title: '宽树轴', nodes: ['nd_wide_root'] },
        ],
        unfiled: [],
      },
    ],
    nodes,
  };

  return JSON.stringify(project);
}

/** 构造 2000 节点规模（50 根 × 每根含自身共 40 节点）的合法 v4 项目 JSON 字符串 */
function build2000NodeProjectJson(): { json: string; targetRootId: string; nodeIds: string[] } {
  const now = '2026-12-25T00:00:00.000Z';
  const nodes: Record<string, {
    id: string;
    title: string;
    body: string;
    time: string;
    color: string;
    media: [];
    links: [];
    children: string[];
  }> = {};
  const axisNodes: string[] = [];
  const nodeIds: string[] = [];
  let targetRootId = '';

  for (let r = 0; r < 50; r++) {
    const rootId = `nd_perf_r${r}`;
    if (r === 25) targetRootId = rootId;
    axisNodes.push(rootId);
    nodeIds.push(rootId);
    const children: string[] = [];
    for (let c = 0; c < 39; c++) {
      const cid = `nd_perf_r${r}_c${c}`;
      children.push(cid);
      nodeIds.push(cid);
      nodes[cid] = {
        id: cid,
        title: `分支 ${r}-${c}`,
        body: '',
        time: '',
        color: '',
        media: [],
        links: [],
        children: [],
      };
    }
    nodes[rootId] = {
      id: rootId,
      title: `主干 ${r}`,
      body: `主干 ${r} 初始正文`,
      time: `2026-01-${String((r % 28) + 1).padStart(2, '0')}`,
      color: '',
      media: [],
      links: [],
      children,
    };
  }

  const project: Project = {
    format: FORMAT,
    version: VERSION,
    meta: { title: '性能基准 2000 节点', createdAt: now, updatedAt: now },
    viewState: {
      view: 'vertical',
      activePage: 'pg_perf',
      connector: 'curve',
      collapsed: {},
    },
    assets: {},
    pages: [
      {
        id: 'pg_perf',
        title: '性能基准页',
        axes: [{ id: 'ax_perf', title: '主时间轴', nodes: axisNodes }],
        unfiled: [],
      },
    ],
    nodes,
  };

  return { json: JSON.stringify(project), targetRootId, nodeIds };
}

async function waitForAppReady(page: CdpPage): Promise<void> {
  await page.evaluate('await TL.readyPromise; return true;');
}

const suite = createSuite('stress');

/* =================================================================== *
 * 1. fuzz：确定性 1500 步随机模糊测试 + 保存点永久保留                *
 * =================================================================== */
await suite.section('fuzz', async () => {
  await suite.check('确定性 1500 步随机混合操作模糊测试（含防环拦截、嵌套 batch、周期性保存点与 undo/redo）', () => {
    const rng = createRng(20261225);
    const store = createStore();

    // 预置若干初始节点便于混合操作立即展开
    const seedAxis = store.activePage().axes[0]!.id;
    const seedA = store.addNodeToAxis(seedAxis)!;
    store.setField(seedA, 'title', '种子甲');
    const seedB = store.addChild(seedA)!;
    store.setField(seedB, 'title', '种子乙');
    const seedC = store.addNodeToAxis(seedAxis)!;
    store.setField(seedC, 'title', '种子丙');
    store.markSaved('file');

    const getAllNodeIds = (): string[] => Object.keys(store.content.nodes);
    const getAllAxisIds = (): string[] =>
      store.content.pages.flatMap((p) => p.axes.map((a) => a.id));

    const stats = {
      illegalMoveRejected: 0,
      undoCount: 0,
      redoCount: 0,
      batchCount: 0,
      saveMarks: 0,
      checkpoints: 0,
    };

    const runOneOp = (step: number, insideBatch: boolean): void => {
      const nodeIds = getAllNodeIds();
      const axisIds = getAllAxisIds();
      const pageIds = store.content.pages.map((p) => p.id);
      const roll = rng.int(100);

      if (roll < 8) {
        const ax = rng.pick(axisIds);
        if (ax) store.addNodeToAxis(ax);
      } else if (roll < 16) {
        const parent = rng.pick(nodeIds);
        if (parent) store.addChild(parent);
        else if (axisIds[0]) store.addNodeToAxis(axisIds[0]);
      } else if (roll < 22) {
        const ref = rng.pick(nodeIds);
        if (ref) store.addSibling(ref);
      } else if (roll < 27) {
        const ref = rng.pick(nodeIds);
        if (ref) store.addSiblingBefore(ref);
      } else if (roll < 31) {
        const pid = rng.pick(pageIds);
        if (pid) store.addUnfiled(pid);
      } else if (roll < 42) {
        const nid = rng.pick(nodeIds);
        if (nid) {
          const field = rng.pick(['title', 'body', 'time', 'color'] as const)!;
          let value = '';
          if (field === 'title') value = `标题_${step}_${rng.int(1000)}`;
          else if (field === 'body') value = `正文行一 ${step}\n正文行二 ${rng.int(9999)}`;
          else if (field === 'time') value = `2026-${rng.int(12) + 1}-${rng.int(28) + 1}`;
          else value = rng.chance(0.25) ? '' : rng.pick(BRANCH_COLORS)!;
          store.setField(nid, field, value);
        }
      } else if (roll < 52) {
        // 移动节点（单选/多选 + 故意混入移入自身或后代的非法调用验证防环）
        const src = rng.pick(nodeIds);
        if (src) {
          if (rng.chance(0.35)) {
            const sub = store.subtreeIds(src);
            const illegalTarget = rng.pick(sub)!;
            const moved = store.moveNodes([src], illegalTarget, 0);
            assert.strictEqual(moved, false, `步骤 ${step}：移入自身或后代(${src} -> ${illegalTarget})必须被拦截`);
            stats.illegalMoveRejected++;
          } else {
            const moveIds: string[] = [src];
            if (nodeIds.length >= 2 && rng.chance(0.4)) {
              const second = rng.pick(nodeIds);
              if (second) moveIds.push(second);
            }
            const containerChoice = rng.int(3);
            let targetContainer = '';
            if (containerChoice === 0 && axisIds.length > 0) {
              targetContainer = rng.pick(axisIds)!;
            } else if (containerChoice === 1 && pageIds.length > 0) {
              targetContainer = store.unfiledId(rng.pick(pageIds)!);
            } else if (nodeIds.length > 0) {
              targetContainer = rng.pick(nodeIds)!;
            }
            if (targetContainer) {
              const list = store.containerList(targetContainer);
              const idx = list ? rng.int(list.length + 1) : 0;
              store.moveNodes(moveIds, targetContainer, idx);
            }
          }
        }
      } else if (roll < 59) {
        // 删除节点（限制避免删空所有节点影响后续操作多样性）
        if (nodeIds.length > 2) {
          const count = rng.chance(0.3) ? 2 : 1;
          const victims: string[] = [];
          for (let i = 0; i < count; i++) {
            const v = rng.pick(nodeIds);
            if (v) victims.push(v);
          }
          store.deleteNodes(victims);
        }
      } else if (roll < 62) {
        if (store.content.pages.length < 6) {
          store.addPage(rng.chance(0.5) ? undefined : `随机页_${step}`);
        } else if (pageIds.length > 1) {
          store.deletePage(rng.pick(pageIds)!);
        }
      } else if (roll < 65) {
        const pid = rng.pick(pageIds);
        if (pid) {
          const page = store.findPage(pid);
          if (page && page.axes.length < 5) {
            store.addAxis(pid, `随机轴_${step}`);
          } else if (axisIds.length > 1) {
            store.deleteAxis(rng.pick(axisIds)!);
          }
        }
      } else if (roll < 71) {
        const nid = rng.pick(nodeIds);
        if (nid) {
          const type: LinkType = rng.pick(['web', 'node', 'axis', 'file'] as const)!;
          if (type === 'web') {
            store.addLink(nid, { type: 'web', target: `https://example.com/${step}`, label: `网页${step}` });
          } else if (type === 'file') {
            store.addLink(nid, { type: 'file', target: `C:\\docs\\f_${step}.txt`, label: `文件${step}` });
          } else if (type === 'axis') {
            const ax = rng.pick(axisIds);
            if (ax) store.addLink(nid, { type: 'axis', target: ax, label: `轴链接${step}` });
          } else {
            const target = rng.pick(nodeIds);
            if (target) {
              const ok = store.addLink(nid, { type: 'node', target, label: `节点链接${step}` });
              if (target === nid) {
                assert.strictEqual(ok, false, `步骤 ${step}：节点自链必须被拒绝`);
              }
            }
          }
        }
      } else if (roll < 74) {
        const withLinks = nodeIds.filter((id) => (store.findNode(id)?.links.length ?? 0) > 0);
        const nid = rng.pick(withLinks);
        if (nid) {
          const len = store.findNode(nid)!.links.length;
          store.removeLink(nid, rng.int(len));
        }
      } else if (roll < 78) {
        const nid = rng.pick(nodeIds);
        if (nid) {
          const mode = rng.chance(0.5) ? 'embed' : 'path';
          const assetId = `as_fz_${rng.int(12)}`;
          store.addAsset(
            {
              id: assetId,
              name: `asset_${assetId}.png`,
              mime: 'image/png',
              mode,
              path: mode === 'path' ? `D:\\media\\${assetId}.png` : '',
            },
            nid,
          );
        }
      } else if (roll < 81) {
        const withMedia = nodeIds.filter((id) => (store.findNode(id)?.media.length ?? 0) > 0);
        const nid = rng.pick(withMedia);
        if (nid) {
          const len = store.findNode(nid)!.media.length;
          store.removeMedia(nid, rng.int(len));
        }
      } else if (roll < 85) {
        const src = rng.pick(nodeIds);
        if (src) {
          const ids = nodeIds.length > 2 && rng.chance(0.35) ? [src, rng.pick(nodeIds)!] : [src];
          store.copyNodes(ids);
        }
      } else if (roll < 88) {
        if (store.clipboard) {
          const targetNode = rng.pick(nodeIds);
          const targetAxis = rng.pick(axisIds);
          if (targetNode && rng.chance(0.5)) {
            store.paste({ nodeId: targetNode, asChild: rng.chance(0.5) });
          } else if (targetAxis) {
            store.paste({ axisId: targetAxis });
          } else {
            store.paste();
          }
        }
      } else if (roll < 91) {
        const src = rng.pick(nodeIds);
        if (src) {
          store.duplicateNodes([src]);
        }
      } else if (roll < 94) {
        const nid = rng.pick(nodeIds);
        if (nid) store.toggleCollapse(nid);
        if (rng.chance(0.5)) store.setView(rng.chance(0.5) ? 'vertical' : 'horizontal');
        if (rng.chance(0.5)) store.setConnector(rng.pick(CONNECTOR_STYLES)!.id);
      } else if (roll < 96 && !insideBatch) {
        // 两层嵌套 batch
        stats.batchCount++;
        store.batch(`外层批处理_${step}`, () => {
          runOneOp(step, true);
          store.batch(`内层批处理_${step}`, () => {
            runOneOp(step, true);
            runOneOp(step, true);
          });
        });
      } else if (roll < 98 && !insideBatch) {
        const n = rng.int(4) + 1;
        for (let i = 0; i < n; i++) {
          if (store.undo() !== null) stats.undoCount++;
        }
      } else if (!insideBatch) {
        const n = rng.int(3) + 1;
        for (let i = 0; i < n; i++) {
          if (store.redo() !== null) stats.redoCount++;
        }
      }

      if (!insideBatch && step > 0 && step % 180 === 0) {
        store.markSaved(rng.chance(0.5) ? 'file' : 'draft');
        stats.saveMarks++;
      }
    };

    const TOTAL_STEPS = 1500;
    for (let step = 1; step <= TOTAL_STEPS; step++) {
      runOneOp(step, false);
      if (step % 150 === 0) {
        assertProjectInvariants(store, `fuzz step ${step}`);
        stats.checkpoints++;
      }
    }

    assertProjectInvariants(store, 'fuzz final (1500)');
    console.log(
      `       （fuzz 1500 步完成：校验点 ${stats.checkpoints + 1} 次，拦截非法移入 ${stats.illegalMoveRejected} 次，嵌套 batch ${stats.batchCount} 次，undo ${stats.undoCount} 次，redo ${stats.redoCount} 次，markSaved ${stats.saveMarks} 次）`,
    );
  });

  await suite.check('保存点永久保留：markSaved("file") 后连续 160 步修改（远超 UNDO_LIMIT=100），一路 undo 到底命中干净状态并精确还原', () => {
    const store = createStore();
    const p1 = store.activePage().id;
    const ax1 = store.activePage().axes[0]!.id;
    store.setProjectTitle('保存点永久保留基线项目');
    const root1 = store.addNodeToAxis(ax1)!;
    store.setField(root1, 'title', '初始根节点 1');
    store.setField(root1, 'body', '初始正文 1');
    store.setField(root1, 'time', '2026-01-01');
    store.setField(root1, 'color', BRANCH_COLORS[0]);
    const child1 = store.addChild(root1)!;
    store.setField(child1, 'title', '初始子节点');
    const p2 = store.addPage('第二页');
    const ax2 = store.findPage(p2)!.axes[0]!.id;
    const root2 = store.addNodeToAxis(ax2)!;
    store.setField(root2, 'title', '第二页节点');
    store.addLink(root1, { type: 'node', target: root2, label: '跨页引用' });
    store.setActivePage(p1);

    store.markSaved('file');
    assert.strictEqual(store.isDirty(), false);
    const savedSnapshot = store.serialize();

    // 连续执行 160 步彼此不合并的独立修改（远超 UNDO_LIMIT = 100）
    const EDITS = 160;
    const added: string[] = [];
    for (let i = 0; i < EDITS; i++) {
      const mod = i % 4;
      if (mod === 0) {
        const nid = store.addNodeToAxis(ax1)!;
        added.push(nid);
      } else if (mod === 1) {
        const target = added[added.length - 1] ?? root1;
        store.setField(target, 'title', `修改步骤_${i}`);
      } else if (mod === 2) {
        const target = added[added.length - 1] ?? root1;
        const cid = store.addChild(target)!;
        added.push(cid);
      } else {
        const target = added[added.length - 1] ?? child1;
        store.setField(target, 'body', `正文步骤_${i}`);
      }
    }

    assert.ok(EDITS > UNDO_LIMIT, '前提：修改步数必须大于 UNDO_LIMIT');
    assert.strictEqual(store.isDirty(), true);

    let undoCount = 0;
    let hitClean = false;
    while (store.canUndo()) {
      const label = store.undo();
      assert.notStrictEqual(label, null);
      undoCount++;
      if (!store.isDirty()) {
        hitClean = true;
      }
    }

    assert.strictEqual(hitClean, true, `连续 ${EDITS} 步后一路撤销必须命中 isDirty() === false`);
    assert.strictEqual(store.isDirty(), false, '撤销到底后必须处于干净状态');
    assert.strictEqual(store.serialize(), savedSnapshot, '撤销到底后序列化内容必须与保存点精确一致');
    console.log(`       （${EDITS} 步修改后实际撤销 ${undoCount} 步精确回到保存点，UNDO_LIMIT=${UNDO_LIMIT}）`);
  });
});

/* =================================================================== *
 * 2. limits & 3. perf（按需启动一次 Chrome 复用页面）                  *
 * =================================================================== */
const needBrowser = suite.wantSection('limits') || suite.wantSection('perf');
if (needBrowser) {
  const browser = await launch({});
  try {
    const page: CdpPage = await browser.newPage(DIST_INDEX_URL);
    const hlp = attachBrowser(browser, page);
    await waitForAppReady(page);

    /* --------------------------------------------------------------- *
     * 2. limits：深树/宽树、100KB & XSS、原型污染、重复素材、坏包保护   *
     * --------------------------------------------------------------- */
    await suite.section('limits', async () => {
      await suite.check('3000 层单链深树 + 1500 兄弟宽树：核心层与浏览器内 load/subtreeIds/pageOrder/locate/searchNodes/serialize 零栈溢出', async () => {
        const json = buildDeepAndWideProjectJson(3000, 1500);

        // 纯 Node 核心层验证
        const nodeStore = createStore();
        nodeStore.load(json);
        const deepSub = nodeStore.subtreeIds('nd_deep_0');
        const wideSub = nodeStore.subtreeIds('nd_wide_root');
        const order = nodeStore.pageOrder('pg_limit');
        const deepLeafLoc = nodeStore.locate('nd_deep_2999');
        const wideLastLoc = nodeStore.locate('nd_wide_1499');
        const deepHits = searchNodes(nodeStore.content, 'pg_limit', 'DEEP_LEAF_MARKER');
        const wideHits = searchNodes(nodeStore.content, 'pg_limit', 'WIDE_LAST_MARKER');
        const reserialized = nodeStore.serialize();

        assert.strictEqual(deepSub.length, 3000);
        assert.strictEqual(wideSub.length, 1501);
        assert.strictEqual(order.length, 4501);
        assert.strictEqual(deepLeafLoc?.parentId, 'nd_deep_2998');
        assert.strictEqual(wideLastLoc?.parentId, 'nd_wide_root');
        assert.strictEqual(deepHits.length, 1);
        assert.strictEqual(deepHits[0]?.nodeId, 'nd_deep_2999');
        assert.strictEqual(wideHits.length, 1);
        assert.strictEqual(wideHits[0]?.nodeId, 'nd_wide_1499');
        assert.ok(reserialized.length > 0);

        // 浏览器 V8 内验证同一套核心 API 零 RangeError
        const browserRes = await page.evaluate<{
          deepLen: number;
          wideLen: number;
          orderLen: number;
          deepParent: string | null;
          wideParent: string | null;
          deepHitId: string | null;
          wideHitId: string | null;
          serializedLen: number;
        }>(`
          const s = TL.core.createStore();
          s.load(${JSON.stringify(json)});
          const deepSub = s.subtreeIds('nd_deep_0');
          const wideSub = s.subtreeIds('nd_wide_root');
          const order = s.pageOrder('pg_limit');
          const deepLeafLoc = s.locate('nd_deep_2999');
          const wideLastLoc = s.locate('nd_wide_1499');
          const deepHits = TL.core.searchNodes(s.content, 'pg_limit', 'DEEP_LEAF_MARKER');
          const wideHits = TL.core.searchNodes(s.content, 'pg_limit', 'WIDE_LAST_MARKER');
          const out = s.serialize();
          return {
            deepLen: deepSub.length,
            wideLen: wideSub.length,
            orderLen: order.length,
            deepParent: deepLeafLoc?.parentId ?? null,
            wideParent: wideLastLoc?.parentId ?? null,
            deepHitId: deepHits[0]?.nodeId ?? null,
            wideHitId: wideHits[0]?.nodeId ?? null,
            serializedLen: out.length,
          };
        `);
        assert.strictEqual(browserRes.deepLen, 3000);
        assert.strictEqual(browserRes.wideLen, 1501);
        assert.strictEqual(browserRes.orderLen, 4501);
        assert.strictEqual(browserRes.deepParent, 'nd_deep_2998');
        assert.strictEqual(browserRes.wideParent, 'nd_wide_root');
        assert.strictEqual(browserRes.deepHitId, 'nd_deep_2999');
        assert.strictEqual(browserRes.wideHitId, 'nd_wide_1499');
        assert.ok(browserRes.serializedLen > 0);
      });

      await suite.check('原型污染防护：节点 ID 为 __proto__ 与 constructor 载入时不污染 Object.prototype', async () => {
        const rawJson = JSON.stringify({
          format: FORMAT,
          version: VERSION,
          meta: { title: '原型污染测试', createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z' },
          viewState: { view: 'vertical', activePage: 'pg_p', connector: 'curve', collapsed: {} },
          assets: {},
          pages: [
            {
              id: 'pg_p',
              title: '页面一',
              axes: [{ id: 'ax_p', title: '主时间轴', nodes: ['__proto__', 'constructor'] }],
              unfiled: [],
            },
          ],
          nodes: JSON.parse(
            '{"__proto__":{"id":"__proto__","title":"proto-node","body":"","time":"","color":"","media":[],"links":[],"children":[],"polluted":"YES"},"constructor":{"id":"constructor","title":"ctor-node","body":"","time":"","color":"","media":[],"links":[],"children":[],"polluted":"YES"}}',
          ),
        });

        const parsed: unknown = JSON.parse(rawJson);
        const { project } = normalizeProject(parsed);
        const store = createStore();
        store.load(rawJson);

        const proto = Object.prototype as Record<string, unknown>;
        assert.strictEqual(proto.polluted, undefined, 'Object.prototype.polluted 必须为 undefined');
        assert.strictEqual(proto.title, undefined, 'Object.prototype.title 必须为 undefined');
        assert.strictEqual(({} as Record<string, unknown>).polluted, undefined);
        assert.strictEqual(hasOwn(project.nodes, '__proto__'), true);
        assert.strictEqual(hasOwn(project.nodes, 'constructor'), true);
        assert.strictEqual(store.findNode('__proto__')?.title, 'proto-node');
        assert.strictEqual(store.findNode('constructor')?.title, 'ctor-node');

        // 浏览器端同样校验
        const browserClean = await page.evaluate<boolean>(`
          const s = TL.core.createStore();
          s.load(${JSON.stringify(rawJson)});
          return Object.prototype.polluted === undefined && Object.prototype.title === undefined && ({}).polluted === undefined;
        `);
        assert.strictEqual(browserClean, true);
      });

      await suite.check('100 KB 超长正文、Emoji、零宽字符与 XSS 注入防护（画布/面板/搜索/打印大纲预览）', async () => {
        const xssImg = '<img src=x onerror="window.__xss=1">';
        const xssScript = '<script>window.__xss=2</script>';
        const specialTitle = `🚀特殊字符\u200b标题 ${xssImg} ${xssScript}`;
        const chunk = '超长正文测试段落0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
        const longBody = `🎉\u200b\u200c\u200d\ufeff${xssImg}${xssScript}\n${chunk.repeat(2600)}`;
        assert.ok(longBody.length > 100_000, `前提：正文长度应超过 100 KB，实际 ${longBody.length}`);

        const res = await page.evaluate<{
          xssVal: unknown;
          cardTitleHasLiteral: boolean;
          cardBodyHasLiteral: boolean;
          cardBodyLen: number;
          cardBadTags: number;
          panelTitleVal: string;
          panelBodyLen: number;
          panelBodyHasLiteral: boolean;
          searchCount: number;
          searchHasLiteral: boolean;
          searchBadTags: number;
          printHasLiteral: boolean;
          printBadTags: number;
        }>(`
          const title = ${JSON.stringify(specialTitle)};
          const body = ${JSON.stringify(longBody)};
          const s = TL.store;
          TL.assets.clear();
          s.reset();
          const ax = s.activePage().axes[0].id;
          const n = s.addNodeToAxis(ax);
          s.setField(n, 'title', title);
          s.setField(n, 'body', body);
          s.select(n);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

          const cardTitleEl = document.querySelector('#canvas .node-card .node-title');
          const cardBodyEl = document.querySelector('#canvas .node-card .node-body');
          const cardBadTags = document.querySelectorAll('#canvas img[src="x"], #canvas script').length;

          const panelTitleEl = document.querySelector('#panel input[data-field="title"]');
          const panelBodyEl = document.querySelector('#panel textarea[data-field="body"]');

          // 搜索结果预览 XSS 检查
          TL.search.open();
          const searchInput = document.querySelector('.search-input');
          searchInput.value = 'onerror';
          searchInput.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => requestAnimationFrame(r));
          const searchItems = document.querySelectorAll('.search-item');
          const searchText = Array.from(searchItems).map((el) => el.textContent ?? '').join(' ');
          const searchBadTags = document.querySelectorAll('.search-overlay img[src="x"], .search-overlay script').length;
          TL.search.close();

          // 打印大纲预览 XSS 检查
          TL.print.show({ mode: 'page' });
          await new Promise((r) => requestAnimationFrame(r));
          const printRoot = document.getElementById('print-root');
          const printText = printRoot?.textContent ?? '';
          const printBadTags = printRoot ? printRoot.querySelectorAll('img[src="x"], script').length : 0;
          TL.print.close();

          return {
            xssVal: window.__xss,
            cardTitleHasLiteral: (cardTitleEl?.textContent ?? '').includes(${JSON.stringify(xssImg)}) && (cardTitleEl?.textContent ?? '').includes(${JSON.stringify(xssScript)}),
            cardBodyHasLiteral: (cardBodyEl?.textContent ?? '').includes(${JSON.stringify(xssImg)}) && (cardBodyEl?.textContent ?? '').includes(${JSON.stringify(xssScript)}),
            cardBodyLen: (cardBodyEl?.textContent ?? '').length,
            cardBadTags,
            panelTitleVal: panelTitleEl?.value ?? '',
            panelBodyLen: (panelBodyEl?.value ?? '').length,
            panelBodyHasLiteral: (panelBodyEl?.value ?? '').includes(${JSON.stringify(xssImg)}) && (panelBodyEl?.value ?? '').includes(${JSON.stringify(xssScript)}),
            searchCount: searchItems.length,
            searchHasLiteral: searchText.includes(${JSON.stringify(xssImg)}) && searchText.includes(${JSON.stringify(xssScript)}),
            searchBadTags,
            printHasLiteral: printText.includes(${JSON.stringify(xssImg)}) && printText.includes(${JSON.stringify(xssScript)}),
            printBadTags,
          };
        `);

        assert.strictEqual(res.xssVal, undefined, 'XSS 载荷绝不能执行');
        assert.strictEqual(res.cardTitleHasLiteral, true, '画布卡片标题应按字面量呈现');
        assert.strictEqual(res.cardBodyHasLiteral, true, '画布卡片正文应按字面量呈现');
        assert.strictEqual(res.cardBodyLen, longBody.length);
        assert.strictEqual(res.cardBadTags, 0);
        assert.strictEqual(res.panelTitleVal, specialTitle);
        assert.strictEqual(res.panelBodyLen, longBody.length);
        assert.strictEqual(res.panelBodyHasLiteral, true);
        assert.ok(res.searchCount >= 1);
        assert.strictEqual(res.searchHasLiteral, true, '搜索结果应按字面量呈现');
        assert.strictEqual(res.searchBadTags, 0);
        assert.strictEqual(res.printHasLiteral, true, '打印大纲预览应按字面量呈现');
        assert.strictEqual(res.printBadTags, 0);
      });

      await suite.check('重复素材 ID 保护：重复调用 addAsset 不覆盖已有元数据且不重复添加引用', () => {
        const store = createStore();
        const ax = store.activePage().axes[0]!.id;
        const nid = store.addNodeToAxis(ax)!;

        const first = store.addAsset(
          { id: 'as_dup_guard', name: 'first.png', mime: 'image/png', mode: 'embed', size: 128 },
          nid,
        );
        const second = store.addAsset(
          {
            id: 'as_dup_guard',
            name: 'evil-overwrite.jpg',
            mime: 'image/jpeg',
            mode: 'path',
            path: 'Z:\\evil.jpg',
            size: 999,
          },
          nid,
        );

        assert.strictEqual(first.reused, false);
        assert.strictEqual(first.changed, true);
        assert.strictEqual(second.reused, true);
        assert.strictEqual(second.changed, false);

        const asset = store.project.assets.as_dup_guard;
        assert.ok(asset);
        assert.strictEqual(asset.name, 'first.png');
        assert.strictEqual(asset.mime, 'image/png');
        assert.strictEqual(asset.mode, 'embed');
        assert.strictEqual(asset.file, 'assets/as_dup_guard.png');
        assert.strictEqual(store.findNode(nid)?.media.length, 1);
      });

      await suite.check('浏览器内坏包与非法版本现场保护：6 类异常输入全部 reject 且编辑区节点与图片 ObjectURL 毫发无损', async () => {
        const safePng = Array.from(makePng(24, 24, [70, 160, 210]));
        const setup = await page.evaluate<{ nodeId: string; beforeUrl: string }>(`
          const s = TL.store;
          TL.assets.clear();
          s.reset();
          const ax = s.activePage().axes[0].id;
          const n = s.addNodeToAxis(ax);
          s.setField(n, 'title', '不可丢失的编辑区节点');
          s.setField(n, 'body', '正在编辑的珍贵正文');
          const png = new Uint8Array(${JSON.stringify(safePng)});
          const beforeUrl = TL.assets.adopt('as_stress_safe', png, 'image/png');
          s.addAsset({ id: 'as_stress_safe', name: 'safe.png', mime: 'image/png', mode: 'embed', size: png.length }, n);
          s.markSaved('file');
          s.select(n);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          return { nodeId: n, beforeUrl };
        `);
        await hlp.waitFor('document.querySelector(".thumb-zoom img")?.naturalWidth === 24', '安全图片渲染完成');

        const outcomes = await page.evaluate<Array<{ label: string; rejected: boolean; message: string }>>(`
          const buildBadVersionZip = async (ver) => {
            const payload = {
              format: 'timeline-edit',
              version: ver,
              meta: { title: '非法版本', createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z' },
              viewState: { view: 'vertical', activePage: 'pg_x', connector: 'curve', collapsed: {} },
              assets: {},
              pages: [{ id: 'pg_x', title: '页', axes: [{ id: 'ax_x', title: '轴', nodes: [] }], unfiled: [] }],
              nodes: {},
            };
            return TL.core.writeZip([{ name: 'project.json', bytes: JSON.stringify(payload) }]);
          };

          const buildCorruptCrcZip = async () => {
            const tmp = TL.core.createStore();
            const ax = tmp.activePage().axes[0].id;
            const tn = tmp.addNodeToAxis(ax);
            tmp.setField(tn, 'title', '坏 CRC');
            const marker = new TextEncoder().encode('STRESS-CRC-FLIP-MARKER-PAYLOAD-999');
            tmp.addAsset({ id: 'as_crc', name: 'crc.bin', mime: 'application/octet-stream', mode: 'embed', size: marker.length }, tn);
            const zipBytes = await TL.core.writeZip([
              { name: 'project.json', bytes: tmp.serialize() },
              { name: 'assets/as_crc.bin', bytes: marker },
            ]);
            const needle = new TextEncoder().encode('STRESS-CRC-FLIP-MARKER');
            let hit = -1;
            outer: for (let i = 0; i <= zipBytes.length - needle.length; i++) {
              for (let j = 0; j < needle.length; j++) {
                if (zipBytes[i + j] !== needle[j]) continue outer;
              }
              hit = i;
              break;
            }
            if (hit < 0) throw new Error('未找到 CRC 篡改锚点');
            const copy = new Uint8Array(zipBytes);
            copy[hit] = copy[hit] ^ 0x01; // 精确翻转 1 bit
            return copy;
          };

          const validSample = await buildBadVersionZip(4);
          const cases = [
            { label: 'empty-bytes', bytes: new Uint8Array(0) },
            { label: 'non-zip-text', bytes: new TextEncoder().encode('this is plain text, not a zip!') },
            { label: 'truncated-zip', bytes: validSample.slice(0, Math.floor(validSample.length / 2)) },
            { label: 'crc-flipped-1bit', bytes: await buildCorruptCrcZip() },
            { label: 'version-3', bytes: await buildBadVersionZip(3) },
            { label: 'version-99', bytes: await buildBadVersionZip(99) },
          ];

          const results = [];
          for (const c of cases) {
            try {
              await TL.fsio.loadFromBytes(c.bytes, c.label + '.zip');
              results.push({ label: c.label, rejected: false, message: '' });
            } catch (err) {
              results.push({
                label: c.label,
                rejected: true,
                message: err instanceof Error ? err.message : String(err),
              });
            }
          }
          return results;
        `);

        for (const r of outcomes) {
          assert.strictEqual(r.rejected, true, `${r.label} 必须返回 rejected Promise`);
          assert.ok(/[\u4e00-\u9fa5]/.test(r.message), `${r.label} 错误说明必须是中文，实际：${r.message}`);
        }
        const byLabel = new Map(outcomes.map((o) => [o.label, o.message]));
        assert.ok(/CRC|损坏|校验/.test(byLabel.get('crc-flipped-1bit') ?? ''), `CRC 篡改提示异常：${byLabel.get('crc-flipped-1bit')}`);
        assert.ok(/旧版|版本/.test(byLabel.get('version-3') ?? ''), `version 3 提示异常：${byLabel.get('version-3')}`);
        assert.ok(/更新版本|升级/.test(byLabel.get('version-99') ?? ''), `version 99 提示异常：${byLabel.get('version-99')}`);

        const intact = await page.evaluate<{
          nodeCount: number;
          title: string;
          body: string;
          hasAsset: boolean;
          currentUrl: string | null;
          domSrc: string | null;
          naturalWidth: number;
        }>(`
          const node = TL.store.findNode(${JSON.stringify(setup.nodeId)});
          const img = document.querySelector('li.node[data-node-id="' + ${JSON.stringify(setup.nodeId)} + '"] .thumb-zoom img');
          return {
            nodeCount: TL.store.nodeCount(),
            title: node?.title ?? '',
            body: node?.body ?? '',
            hasAsset: TL.assets.has('as_stress_safe'),
            currentUrl: TL.assets.urlOf('as_stress_safe'),
            domSrc: img?.getAttribute('src') ?? null,
            naturalWidth: img?.naturalWidth ?? 0,
          };
        `);
        assert.strictEqual(intact.nodeCount, 1);
        assert.strictEqual(intact.title, '不可丢失的编辑区节点');
        assert.strictEqual(intact.body, '正在编辑的珍贵正文');
        assert.strictEqual(intact.hasAsset, true);
        assert.strictEqual(intact.currentUrl, setup.beforeUrl);
        assert.strictEqual(intact.domSrc, setup.beforeUrl);
        assert.strictEqual(intact.naturalWidth, 24);
      });

      assert.deepStrictEqual(page.errors, [], 'limits 节不应产生页面错误');
    });

    /* --------------------------------------------------------------- *
     * 3. perf：真实 Chrome file:// 四项性能基线实测                    *
     * --------------------------------------------------------------- */
    await suite.section('perf', async () => {
      const fixture = build2000NodeProjectJson();

      await suite.check('perf-1：2000 节点页面全量画布首次渲染耗时 < 800ms', async () => {
        const res = await page.evaluate<{
          nodeCount: number;
          renderedCards: number;
          renderMs: number;
        }>(`
          TL.assets.clear();
          TL.store.load(${JSON.stringify(fixture.json)});
          TL.store.select(${JSON.stringify(fixture.targetRootId)});
          const t0 = performance.now();
          TL.canvas.renderFull();
          const renderMs = performance.now() - t0;
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          return {
            nodeCount: TL.store.nodeCount(),
            renderedCards: document.querySelectorAll('#canvas .node-card').length,
            renderMs: Math.round(renderMs * 100) / 100,
          };
        `);
        console.log(`       [perf] 2000 节点全量画布首次渲染：${res.renderMs.toFixed(2)}ms（阈值 < 800ms）`);
        assert.strictEqual(res.nodeCount, 2000);
        assert.strictEqual(res.renderedCards, 2000);
        assert.ok(res.renderMs < 800, `全量渲染耗时 ${res.renderMs.toFixed(2)}ms 超过 800ms`);
      });

      await suite.check('perf-2：2000 节点下面板修改单节点标题/正文触发 patchNode 30 次按键平均耗时 < 16ms', async () => {
        const res = await page.evaluate<{
          renderedCards: number;
          panelPreserved: boolean;
          avgMs: number;
          maxMs: number;
          finalTitle: string | null;
          finalBody: string | null;
        }>(`
          if (TL.store.nodeCount() !== 2000) {
            TL.assets.clear();
            TL.store.load(${JSON.stringify(fixture.json)});
          }
          const targetId = ${JSON.stringify(fixture.targetRootId)};
          TL.store.select(targetId);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

          const titleIn = document.querySelector('#panel input[data-field="title"]');
          const bodyIn = document.querySelector('#panel textarea[data-field="body"]');
          if (!titleIn || !bodyIn) throw new Error('找不到面板标题或正文输入框');

          // 预热
          titleIn.focus();
          titleIn.value = '预热标题';
          titleIn.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => requestAnimationFrame(r));

          const samples = [];
          for (let i = 0; i < 15; i++) {
            titleIn.value = '基线标题-' + i;
            const t0 = performance.now();
            titleIn.dispatchEvent(new Event('input', { bubbles: true }));
            samples.push(performance.now() - t0);
            await new Promise((r) => requestAnimationFrame(r));
          }
          bodyIn.focus();
          for (let i = 0; i < 15; i++) {
            bodyIn.value = '基线正文-' + i;
            const t0 = performance.now();
            bodyIn.dispatchEvent(new Event('input', { bubbles: true }));
            samples.push(performance.now() - t0);
            await new Promise((r) => requestAnimationFrame(r));
          }

          const avgMs = samples.reduce((a, b) => a + b, 0) / samples.length;
          const maxMs = Math.max(...samples);
          const card = document.querySelector('#canvas li.node[data-node-id="' + targetId + '"] > .node-card');
          return {
            renderedCards: document.querySelectorAll('#canvas .node-card').length,
            panelPreserved:
              document.querySelector('#panel input[data-field="title"]') === titleIn &&
              document.querySelector('#panel textarea[data-field="body"]') === bodyIn,
            avgMs: Math.round(avgMs * 100) / 100,
            maxMs: Math.round(maxMs * 100) / 100,
            finalTitle: card?.querySelector('.node-title')?.textContent ?? null,
            finalBody: card?.querySelector('.node-body')?.textContent ?? null,
          };
        `);
        console.log(
          `       [perf] 2000 节点面板 patchNode 30 次按键：平均 ${res.avgMs.toFixed(2)}ms，最慢 ${res.maxMs.toFixed(2)}ms（阈值平均 < 16ms）`,
        );
        assert.strictEqual(res.renderedCards, 2000);
        assert.strictEqual(res.panelPreserved, true);
        assert.strictEqual(res.finalTitle, '基线标题-14');
        assert.strictEqual(res.finalBody, '基线正文-14');
        assert.ok(res.avgMs < 16, `patchNode 平均耗时 ${res.avgMs.toFixed(2)}ms 超过 16ms`);
      });

      await suite.check('perf-3：2000 节点下 store.setField（Immer + O(1) isDirty）50 次连续提交平均纯数据耗时 < 5ms', async () => {
        const res = await page.evaluate<{
          avgMs: number;
          maxMs: number;
          dirtyAfter: boolean;
        }>(`
          const pure = TL.core.createStore();
          pure.load(${JSON.stringify(fixture.json)});
          pure.markSaved('file');
          const ids = ${JSON.stringify(fixture.nodeIds)};

          // 预热
          pure.setField(ids[0], 'title', 'warmup');
          pure.isDirty();

          const samples = [];
          for (let i = 0; i < 50; i++) {
            const nid = ids[i % ids.length];
            const t0 = performance.now();
            pure.setField(nid, 'title', '纯数据基线-' + i);
            const dirty = pure.isDirty();
            samples.push(performance.now() - t0);
            if (!dirty) throw new Error('isDirty() 应返回 true');
          }
          const avgMs = samples.reduce((a, b) => a + b, 0) / samples.length;
          const maxMs = Math.max(...samples);
          return {
            avgMs: Math.round(avgMs * 100) / 100,
            maxMs: Math.round(maxMs * 100) / 100,
            dirtyAfter: pure.isDirty(),
          };
        `);
        console.log(
          `       [perf] 2000 节点纯数据 setField+isDirty 50 次提交：平均 ${res.avgMs.toFixed(2)}ms，最慢 ${res.maxMs.toFixed(2)}ms（阈值平均 < 5ms）`,
        );
        assert.strictEqual(res.dirtyAfter, true);
        assert.ok(res.avgMs < 5, `纯数据提交平均耗时 ${res.avgMs.toFixed(2)}ms 超过 5ms`);
      });

      await suite.check('perf-4：50 节点多层级大纲 TL.png.exportOutlineToPng 耗时 < 1500ms 且产出有效 PNG', async () => {
        const sampleImg = Array.from(makePng(120, 80, [85, 155, 225]));
        const res = await page.evaluate<{
          nodeCount: number;
          elapsedMs: number;
          width: number;
          height: number;
          bytes: number[];
        }>(`
          const s = TL.store;
          TL.assets.clear();
          s.reset();
          s.setProjectTitle('50 节点 PNG 性能基准');
          const ax = s.activePage().axes[0].id;
          s.setAxisTitle(ax, '多层级主轴');

          const imgBytes = new Uint8Array(${JSON.stringify(sampleImg)});
          TL.assets.adopt('as_perf_png', imgBytes, 'image/png');

          // 5 根 × (1 根 + 3 子 × (1 子 + 2 孙)) = 5 × 10 = 50 节点
          s.batch('构建 50 节点多层级大纲', () => {
            for (let r = 0; r < 5; r++) {
              const root = s.addNodeToAxis(ax);
              s.setField(root, 'title', '根节点 ' + (r + 1));
              s.setField(root, 'time', '2026-0' + (r + 1) + '-01');
              s.setField(root, 'body', '这是一段多层级大纲性能基准正文，包含中文与 English 混排。\\n第二行说明文字。');
              if (r === 0) {
                s.addAsset(
                  { id: 'as_perf_png', name: 'bench.png', mime: 'image/png', mode: 'embed', size: imgBytes.length },
                  root,
                );
              }
              for (let c = 0; c < 3; c++) {
                const child = s.addChild(root);
                s.setField(child, 'title', '二级节点 ' + (r + 1) + '-' + (c + 1));
                s.setField(child, 'body', '子级正文说明文本');
                for (let g = 0; g < 2; g++) {
                  const grand = s.addChild(child);
                  s.setField(grand, 'title', '三级节点 ' + (r + 1) + '-' + (c + 1) + '-' + (g + 1));
                }
              }
            }
          });
          s.select(null);

          const t0 = performance.now();
          const out = await TL.png.exportOutlineToPng({
            store: s,
            assets: TL.assets,
            scope: { mode: 'page' },
            getTypography: () => TL.workspace.getSettings().typography.roles,
            getFontFamilyForRole: (role) => TL.fonts.getFontFamilyForRole(role),
          });
          const elapsedMs = performance.now() - t0;
          return {
            nodeCount: s.nodeCount(),
            elapsedMs: Math.round(elapsedMs * 100) / 100,
            width: out.width,
            height: out.height,
            bytes: Array.from(out.bytes),
          };
        `);

        console.log(
          `       [perf] 50 节点多层级大纲 exportOutlineToPng：${res.elapsedMs.toFixed(2)}ms，${res.width}x${res.height}（阈值 < 1500ms）`,
        );
        assert.strictEqual(res.nodeCount, 50);
        assert.ok(res.elapsedMs < 1500, `PNG 导出耗时 ${res.elapsedMs.toFixed(2)}ms 超过 1500ms`);

        const pngBuf = Buffer.from(res.bytes);
        assert.deepStrictEqual(
          pngBuf.subarray(0, 8),
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          'PNG 魔数校验失败',
        );
        const decoded = decodePng(pngBuf);
        assert.strictEqual(decoded.width, res.width);
        assert.strictEqual(decoded.height, res.height);
        assert.ok(decoded.width > 0 && decoded.height > 0);
      });

      assert.deepStrictEqual(page.errors, [], 'perf 节不应产生页面错误');
    });
  } finally {
    await browser.close();
  }
}

suite.finish(`stress：全部 ${suite.passed} 项压力、安全与性能基线测试通过`);
