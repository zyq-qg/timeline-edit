import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FORMAT, MAX_EMBED_BYTES, UNDO_LIMIT, VERSION } from '../../src/core/constants.ts';
import { branchColor, connectorStyle, shade, tint } from '../../src/core/utils/color.ts';
import { cnNum, formatSize, safeFileName } from '../../src/core/utils/format.ts';
import { normalizeProject } from '../../src/core/model/schema.ts';
import { emptyProject } from '../../src/core/model/tree.ts';
import { createStore } from '../../src/core/store/store.ts';

describe('unit-core (part 1): 工具函数、v4 结构校验与 Immer 补丁 Store (R-01 ~ R-03)', () => {
  it('通用工具函数边界：cnNum、safeFileName、formatSize、配色', () => {
    assert.equal(cnNum(1), '一');
    assert.equal(cnNum(10), '十');
    assert.equal(cnNum(12), '十二');
    assert.equal(cnNum(20), '二十');
    assert.equal(cnNum(25), '二十五');
    assert.equal(cnNum(99), '九十九');
    assert.equal(cnNum(100), '100');

    assert.equal(safeFileName('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j');
    assert.equal(safeFileName('...'), '未命名');
    assert.equal(safeFileName(''), '未命名');
    assert.equal(safeFileName('x'.repeat(120)).length, 80);

    assert.equal(formatSize(0), '0 B');
    assert.equal(formatSize(MAX_EMBED_BYTES), '200.0 MB');

    assert.equal(branchColor(-1), branchColor(7));
    assert.match(tint('#e8837e', 0.62), /^#[0-9a-f]{6}$/);
    assert.match(shade('#e8837e', 0.7), /^#[0-9a-f]{6}$/);
    assert.equal(connectorStyle('rounded'), 'rounded');
    assert.equal(connectorStyle('invalid'), 'curve');
  });

  it('normalizeProject：严格拦截非法格式、旧版本、未来版本、重复 ID、缺子节点与成环', () => {
    assert.throws(() => normalizeProject(null), /内容为空或不是有效的 JSON/);
    assert.throws(() => normalizeProject([]), /内容为空或不是有效的 JSON/);
    assert.throws(() => normalizeProject({ format: 'wrong', version: VERSION }), /这不是时间轴编辑工具的项目文件/);
    assert.throws(() => normalizeProject({ format: FORMAT, version: '2abc' }), /缺少有效的版本号/);
    assert.throws(() => normalizeProject({ format: FORMAT, version: 3 }), /旧版格式/);
    assert.throws(() => normalizeProject({ format: FORMAT, version: 99 }), /更新版本的工具创建/);

    // 页面 ID 重复 & 跨页面时间轴 ID 重复
    const base = emptyProject();
    assert.throws(
      () =>
        normalizeProject({
          ...base,
          pages: [
            { id: 'p_dup', title: '一', axes: [{ id: 'a1', title: '轴1', nodes: [] }], unfiled: [] },
            { id: 'p_dup', title: '二', axes: [{ id: 'a2', title: '轴2', nodes: [] }], unfiled: [] },
          ],
        }),
      /页面 ID 重复/
    );
    assert.throws(
      () =>
        normalizeProject({
          ...base,
          pages: [
            { id: 'p1', title: '一', axes: [{ id: 'ax_dup', title: '轴1', nodes: [] }], unfiled: [] },
            { id: 'p2', title: '二', axes: [{ id: 'ax_dup', title: '轴2', nodes: [] }], unfiled: [] },
          ],
        }),
      /时间轴 ID 重复/
    );

    // 子节点不存在
    assert.throws(
      () =>
        normalizeProject({
          ...base,
          pages: [{ id: 'p1', title: '一', axes: [{ id: 'a1', title: '轴', nodes: ['n1'] }], unfiled: [] }],
          nodes: {
            n1: { id: 'n1', title: '甲', body: '', time: '', color: '', media: [], links: [], children: ['n_missing'] },
          },
        }),
      /找不到节点「n_missing」/
    );

    // 成环 & 孤立环
    assert.throws(
      () =>
        normalizeProject({
          ...base,
          pages: [{ id: 'p1', title: '一', axes: [{ id: 'a1', title: '轴', nodes: ['n1'] }], unfiled: [] }],
          nodes: {
            n1: { id: 'n1', title: '甲', body: '', time: '', color: '', media: [], links: [], children: ['n2'] },
            n2: { id: 'n2', title: '乙', body: '', time: '', color: '', media: [], links: [], children: ['n1'] },
          },
        }),
      /被重复引用或形成了环/
    );
    assert.throws(
      () =>
        normalizeProject({
          ...base,
          pages: [{ id: 'p1', title: '一', axes: [{ id: 'a1', title: '轴', nodes: [] }], unfiled: [] }],
          nodes: {
            c1: { id: 'c1', title: '孤环1', body: '', time: '', color: '', media: [], links: [], children: ['c2'] },
            c2: { id: 'c2', title: '孤环2', body: '', time: '', color: '', media: [], links: [], children: ['c1'] },
          },
        }),
      /被重复引用或形成了环/
    );
  });

  it('normalizeProject：防原型污染、3500 层极深树显式栈不爆栈、孤儿回收与坏链接清理', () => {
    // 1. __proto__ / constructor 作为节点 ID 绝不污染 Object.prototype
    const protoPayload = JSON.parse(
      `{"format":"${FORMAT}","version":${VERSION},"pages":[{"id":"p1","title":"页","axes":[{"id":"a1","title":"轴","nodes":["__proto__","constructor"]}],"unfiled":[]}],"nodes":{"__proto__":{"id":"__proto__","title":"特殊1","polluted":"yes","children":[]},"constructor":{"id":"constructor","title":"特殊2","children":[]}}}`
    );
    const normProto = normalizeProject(protoPayload);
    assert.equal(({} as Record<string, unknown>).polluted, undefined, 'Object.prototype 不得被污染');
    assert.equal(normProto.project.nodes['__proto__']?.title, '特殊1');
    assert.equal(normProto.project.nodes['constructor']?.title, '特殊2');

    // 2. 3500 层深度树不爆栈
    const depth = 3500;
    const deepNodes: Record<string, unknown> = {};
    for (let i = 0; i < depth; i++) {
      deepNodes[`n_${i}`] = {
        id: `n_${i}`,
        title: `层${i}`,
        children: i + 1 < depth ? [`n_${i + 1}`] : [],
      };
    }
    const store = createStore();
    store.load({
      format: FORMAT,
      version: VERSION,
      pages: [{ id: 'p1', title: '深页', axes: [{ id: 'a1', title: '深轴', nodes: ['n_0'] }], unfiled: [] }],
      nodes: deepNodes,
    });
    assert.equal(store.nodeCount(), depth);
    assert.equal(store.subtreeIds('n_0').length, depth);
    assert.equal(store.isInside(`n_${depth - 1}`, 'n_0'), true);
    assert.equal(store.locate(`n_${depth - 1}`)?.parentId, `n_${depth - 2}`);

    // 3. 孤儿节点收入首页 unfiled、embed 素材自动补 file、自指/悬空链接丢弃并告警
    const repairRes = normalizeProject({
      format: FORMAT,
      version: VERSION,
      assets: {
        as1: { name: 'pic.png', mime: 'image/png', mode: 'embed', file: '' },
      },
      pages: [],
      nodes: {
        orphan1: {
          id: 'orphan1',
          title: '游离父',
          links: [
            { type: 'node', target: 'orphan1', label: '自指' },
            { type: 'node', target: 'ghost', label: '不存在' },
          ],
          children: ['orphan2'],
        },
        orphan2: { id: 'orphan2', title: '游离子', children: [] },
      },
    });
    assert.equal(repairRes.project.assets.as1?.file, 'assets/as1.png');
    assert.deepEqual(repairRes.project.pages[0]?.unfiled, ['orphan1']);
    assert.equal(repairRes.project.nodes.orphan1?.links.length, 0);
    assert.equal(repairRes.warnings.length, 3);
  });

  it('Immer 补丁撤销栈：增删改移、500ms 合并与保存点断开、批处理、超 100 步栈上限仍保住保存点', () => {
    const s = createStore();
    const startJson = s.serialize();
    assert.equal(s.isDirty(), false);

    const axisId = s.activePage().axes[0]!.id;
    const n1 = s.addNodeToAxis(axisId)!;
    assert.equal(s.isDirty(), true);

    // 连续 setField 同节点同字段在 500ms 内合并为一步撤销
    s.setField(n1, 'title', '第');
    s.setField(n1, 'title', '第一');
    s.setField(n1, 'title', '第一站');
    assert.equal(s.undo(), '修改标题');
    assert.equal(s.findNode(n1)?.title, '');
    assert.equal(s.undo(), '新增节点');
    assert.equal(s.isDirty(), false);
    assert.equal(s.serialize(), startJson, '全部撤销后 JSON 含 updatedAt 应精确还原');

    // markSaved 必须断开 500ms 输入合并
    s.redo(); // 新增节点
    s.setField(n1, 'title', '保存前');
    s.markSaved('file');
    assert.equal(s.isDirty(), false);
    s.setField(n1, 'title', '保存后立刻改');
    assert.equal(s.isDirty(), true);
    assert.equal(s.undo(), '修改标题');
    assert.equal(s.findNode(n1)?.title, '保存前');
    assert.equal(s.isDirty(), false, '保存后输入一次再撤销一步，必须精确回到干净保存点');

    // 超出 UNDO_LIMIT (100) 次操作后，栈底保存点不能被丢弃
    for (let i = 0; i < UNDO_LIMIT + 45; i++) {
      s.addNodeToAxis(axisId);
    }
    assert.equal(s.isDirty(), true);
    let reachedClean = false;
    let guard = 0;
    while (s.undo() !== null && guard++ < 500) {
      if (!s.isDirty()) {
        reachedClean = true;
        assert.equal(s.findNode(n1)?.title, '保存前');
      }
    }
    assert.equal(reachedClean, true, '超出撤销上限后连续撤销仍必须能回到保存点');

    // 嵌套 batch 合为单步撤销
    s.markSaved('file');
    s.batch('批量建树', () => {
      const p = s.addNodeToAxis(axisId)!;
      s.setField(p, 'title', '批父');
      s.batch('内层批', () => {
        const c1 = s.addChild(p)!;
        s.setField(c1, 'title', '批子1');
        const c2 = s.addChild(p)!;
        s.setField(c2, 'title', '批子2');
      });
    });
    assert.equal(s.undo(), '批量建树');
    assert.equal(s.isDirty(), false);
  });

  it('浏览状态与内容彻底解耦：切视图/连线/切页/折叠不标脏、不清重做栈、不随撤销回退', () => {
    const s = createStore();
    const ax = s.activePage().axes[0]!.id;
    const parent = s.addNodeToAxis(ax)!;
    const child = s.addChild(parent)!;
    s.setField(parent, 'title', '父');
    s.setField(child, 'title', '子');
    const p2 = s.addPage();
    assert.equal(s.findPage(p2)?.title, '页面二');
    s.markSaved('file');
    assert.equal(s.isDirty(), false);

    // 切换浏览状态不标脏
    s.setView('horizontal');
    s.setConnector('rounded');
    s.setActivePage(s.project.pages[0]!.id);
    s.toggleCollapse(parent);
    assert.equal(s.isCollapsed(parent), true);
    assert.equal(s.isDirty(), false, '切换视图、连接线、页面、折叠均不应把已保存项目标脏');

    // 修改内容 -> 撤销 -> 切浏览状态 -> 重做栈不得被清空，且浏览状态保持当前值
    s.setField(parent, 'title', '父-改');
    assert.equal(s.undo(), '修改标题');
    assert.equal(s.canRedo(), true);
    s.setView('vertical');
    s.setConnector('orthogonal');
    assert.equal(s.canRedo(), true, '瞬态浏览操作绝不能清空重做栈');
    assert.equal(s.redo(), '修改标题');
    assert.equal(s.viewState.view, 'vertical');
    assert.equal(s.viewState.connector, 'orthogonal');
    assert.equal(s.isCollapsed(parent), true);
  });

  it('删除清理悬空链接、页面命名补缺、复制/粘贴 ID 与内部链接重映射、原地复制无污染', () => {
    const s = createStore();
    const p1 = s.activePage().id;
    const ax1 = s.activePage().axes[0]!.id;
    const a = s.addNodeToAxis(ax1)!;
    const aChild = s.addChild(a)!;
    const b = s.addNodeToAxis(ax1)!;
    s.setField(a, 'title', '甲');
    s.setField(aChild, 'title', '甲子');
    s.setField(b, 'title', '乙');

    // 内部互链 + 外部链
    assert.equal(s.addLink(a, { type: 'node', target: a, label: '自指应失败' }), false);
    assert.equal(s.addLink(a, { type: 'node', target: aChild, label: '去子节点' }), true);
    assert.equal(s.addLink(aChild, { type: 'node', target: b, label: '去外部乙' }), true);

    // 登记素材并挂载到甲
    const assetRes = s.addAsset({ id: 'as_fixed', name: 'hero.jpg', mime: 'image/jpeg', mode: 'embed' }, a);
    assert.equal(assetRes.reused, false);
    // 重复素材 ID 不覆盖元数据、同一节点不重复挂引用
    const dupRes = s.addAsset({ id: 'as_fixed', name: 'other.png', mime: 'image/png', mode: 'path' }, a);
    assert.equal(dupRes.reused, true);
    assert.equal(s.project.assets.as_fixed?.name, 'hero.jpg');
    assert.equal(s.findNode(a)?.media.length, 1);

    // 复制 [a, aChild]（topmost 应只取 a）并粘贴：内部链接必须重映射到新子节点，外部链接仍指向 b
    s.copyNodes([a, aChild]);
    const pasted = s.paste({ nodeId: b, asChild: false })!;
    assert.equal(pasted.roots.length, 1);
    const aCopy = pasted.roots[0]!;
    const aChildCopy = s.findNode(aCopy)!.children[0]!;
    assert.notEqual(aCopy, a);
    assert.notEqual(aChildCopy, aChild);
    assert.equal(s.findNode(aCopy)!.links[0]?.target, aChildCopy, '内部节点链接应跟随指向新副本');
    assert.equal(s.findNode(aChildCopy)!.links[0]?.target, b, '外部存活节点链接应保持原目标');

    // 原地复制多选 [a, b]：不覆盖剪贴板，严格只多出 2 个顶层节点（无 n^2 膨胀）
    const beforeRootCount = s.activePage().axes[0]!.nodes.length;
    const dupMade = s.duplicateNodes([a, b]);
    assert.equal(dupMade.length, 2);
    assert.equal(s.activePage().axes[0]!.nodes.length, beforeRootCount + 2);
    assert.deepEqual(s.clipboard?.roots, [a], '原地复制不得污染剪贴板');

    // 跨项目粘贴：reset 后剪贴板仍在，粘贴自动补回 as_fixed 素材记录，且失效外部链接 b 自动剔除
    s.reset();
    const newAx = s.activePage().axes[0]!.id;
    const crossPaste = s.paste({ axisId: newAx })!;
    assert.deepEqual(crossPaste.missingAssets, ['as_fixed']);
    assert.equal(s.project.assets.as_fixed?.name, 'hero.jpg');
    const crossRoot = crossPaste.roots[0]!;
    const crossChild = s.findNode(crossRoot)!.children[0]!;
    assert.equal(s.findNode(crossRoot)!.links.length, 1);
    assert.equal(s.findNode(crossChild)!.links.length, 0, '跨项目不存在的外部链接应自动清理');

    // 页面命名补缺与跨页删页清理悬空链接
    const pg2 = s.addPage();
    const pg3 = s.addPage();
    assert.equal(s.findPage(pg2)?.title, '页面二');
    assert.equal(s.findPage(pg3)?.title, '页面三');
    const pg2Ax = s.findPage(pg2)!.axes[0]!.id;
    const pg2Node = s.addNodeToAxis(pg2Ax)!;
    // 在首页节点上加指向页面二节点和页面二时间轴的链接
    assert.equal(s.addLink(crossRoot, { type: 'node', target: pg2Node, label: '跨页节点' }), true);
    assert.equal(s.addLink(crossRoot, { type: 'axis', target: pg2Ax, label: '跨页轴' }), true);

    // 删除页面二：应同步清理首页上的两条跨页链接（仅剩首页内部链接 crossChild），且再新建页面应补回「页面二」
    assert.equal(s.findNode(crossRoot)!.links.length, 3);
    assert.equal(s.deletePage(pg2), true);
    assert.equal(s.findNode(crossRoot)!.links.length, 1, '删页必须同步清理全项目指向该页的两条跨页链接');
    assert.equal(s.findNode(crossRoot)!.links[0]?.target, crossChild);
    const savedText = s.serialize();
    assert.deepEqual(s.load(savedText), [], '删页后存盘再载入应零警告');

    const refilledPg = s.addPage();
    assert.equal(s.findPage(refilledPg)?.title, '页面二', '删除页面二后再新建必须补回「页面二」');
    void p1;
  });
});
