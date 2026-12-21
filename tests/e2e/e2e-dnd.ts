/* 浏览器 E2E（拖拽重排与自动滚动画布）：sort / autoscroll
 *   node tests/e2e/e2e-dnd.ts
 *   node tests/e2e/e2e-dnd.ts --section=sort,autoscroll
 */

import assert from 'node:assert/strict';
import { launch, type CdpPage } from '../harness/cdp.ts';
import { attachBrowser, createSuite, DIST_INDEX_URL } from '../harness/helpers.ts';

async function nextFrames(page: CdpPage, count = 2): Promise<void> {
  await page.evaluate(
    `for (let i = 0; i < ${count}; i++) {` +
      `  await new Promise((r) => requestAnimationFrame(r));` +
      `} return true;`,
  );
}

interface SortTreeIds {
  pageId: string;
  axisId: string;
  n0: string;
  n1: string;
  n2: string;
  n3: string;
}

async function setupFourNodes(page: CdpPage): Promise<SortTreeIds> {
  const ids = await page.evaluate<SortTreeIds>(`
    const s = TL.store;
    s.reset();
    const pageId = s.activePage().id;
    const axisId = s.activePage().axes[0].id;
    const titles = ['节点零', '节点一', '节点二', '节点三'];
    const created = titles.map((t) => {
      const id = s.addNodeToAxis(axisId);
      s.setField(id, 'title', t);
      return id;
    });
    s.select(null);
    return {
      pageId,
      axisId,
      n0: created[0],
      n1: created[1],
      n2: created[2],
      n3: created[3],
    };
  `);
  await nextFrames(page);
  return ids;
}

async function runSortSection(
  suite: ReturnType<typeof createSuite>,
  page: CdpPage,
): Promise<void> {
  await suite.check('同轴上下排序：<25% 插到前面（drop-before），>75% 插到后面（drop-after）', async () => {
    const ids = await setupFourNodes(page);

    // 1. 把 n1 拖到 n0 顶部 <25% 区域（10%）-> drop-before，顺序变为 [n1, n0, n2, n3]
    const beforeDrop = await page.evaluate<{
      markedBefore: boolean;
      order: string[];
    }>(`
      const src = document.querySelector('li.node[data-node-id="${ids.n1}"] > .node-card');
      const dst = document.querySelector('li.node[data-node-id="${ids.n0}"] > .node-card');
      const r = dst.getBoundingClientRect();
      const dt = new DataTransfer();
      const x = r.left + r.width / 2;
      const y = r.top + r.height * 0.1;
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      const markedBefore = dst.classList.contains('drop-before');
      dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      await new Promise((res) => requestAnimationFrame(res));
      return {
        markedBefore,
        order: TL.store.activePage().axes[0].nodes.slice(),
      };
    `);
    assert.strictEqual(beforeDrop.markedBefore, true, '<25% 区域应高亮 .drop-before');
    assert.deepStrictEqual(
      beforeDrop.order,
      [ids.n1, ids.n0, ids.n2, ids.n3],
      'n1 应插到 n0 前面',
    );

    // 2. 把 n1 拖到 n2 底部 >75% 区域（90%）-> drop-after，顺序变为 [n0, n2, n1, n3]
    const afterDrop = await page.evaluate<{
      markedAfter: boolean;
      order: string[];
    }>(`
      const src = document.querySelector('li.node[data-node-id="${ids.n1}"] > .node-card');
      const dst = document.querySelector('li.node[data-node-id="${ids.n2}"] > .node-card');
      const r = dst.getBoundingClientRect();
      const dt = new DataTransfer();
      const x = r.left + r.width / 2;
      const y = r.top + r.height * 0.9;
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      const markedAfter = dst.classList.contains('drop-after');
      dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      await new Promise((res) => requestAnimationFrame(res));
      return {
        markedAfter,
        order: TL.store.activePage().axes[0].nodes.slice(),
      };
    `);
    assert.strictEqual(afterDrop.markedAfter, true, '>75% 区域应高亮 .drop-after');
    assert.deepStrictEqual(
      afterDrop.order,
      [ids.n0, ids.n2, ids.n1, ids.n3],
      'n1 应插到 n2 后面',
    );
  });

  await suite.check('拖入卡片中部（25%~75%）成为子节点并自动展开已折叠目标', async () => {
    const ids = await setupFourNodes(page);
    const childId = await page.evaluate<string>(`
      const c = TL.store.addChild(${JSON.stringify(ids.n0)});
      TL.store.setField(c, 'title', '已有子节点');
      TL.store.toggleCollapse(${JSON.stringify(ids.n0)});
      TL.store.select(null);
      return c;
    `);
    await nextFrames(page);

    assert.strictEqual(
      await page.evaluate<boolean>(`return TL.store.isCollapsed(${JSON.stringify(ids.n0)});`),
      true,
      '测试前提：目标节点应处于折叠状态',
    );

    const res = await page.evaluate<{
      markedInside: boolean;
      parentOfMoved: string | null;
      collapsedAfter: boolean;
      childrenOrder: string[];
      movedCardVisible: boolean;
    }>(`
      const src = document.querySelector('li.node[data-node-id="${ids.n1}"] > .node-card');
      const dst = document.querySelector('li.node[data-node-id="${ids.n0}"] > .node-card');
      const r = dst.getBoundingClientRect();
      const dt = new DataTransfer();
      const x = r.left + r.width * 0.5;
      const y = r.top + r.height * 0.5;
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      const markedInside = dst.classList.contains('drop-inside');
      dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      await new Promise((res) => requestAnimationFrame(res));
      return {
        markedInside,
        parentOfMoved: TL.store.locate(${JSON.stringify(ids.n1)})?.parentId ?? null,
        collapsedAfter: TL.store.isCollapsed(${JSON.stringify(ids.n0)}),
        childrenOrder: TL.store.findNode(${JSON.stringify(ids.n0)}).children.slice(),
        movedCardVisible: Boolean(document.querySelector('li.node[data-node-id="${ids.n1}"] > .node-card')),
      };
    `);

    assert.strictEqual(res.markedInside, true, '25%~75% 区域应高亮 .drop-inside');
    assert.strictEqual(res.parentOfMoved, ids.n0, 'n1 应成为 n0 的子节点');
    assert.strictEqual(res.collapsedAfter, false, '拖入后已折叠目标应自动展开');
    assert.deepStrictEqual(res.childrenOrder, [childId, ids.n1]);
    assert.strictEqual(res.movedCardVisible, true, '展开后子节点卡片应在画布可见');
  });

  await suite.check('把子节点拖回时间轴空白处回到顶层末尾', async () => {
    const ids = await setupFourNodes(page);
    const childId = await page.evaluate<string>(`
      const c = TL.store.addChild(${JSON.stringify(ids.n0)});
      TL.store.setField(c, 'title', '待拖出子节点');
      TL.store.select(null);
      return c;
    `);
    await nextFrames(page);

    const res = await page.evaluate<{
      markedAppend: boolean;
      parentAfter: string | null;
      rootsAfter: string[];
    }>(`
      const src = document.querySelector('li.node[data-node-id="${childId}"] > .node-card');
      const dst = document.querySelector('.axis:not(.axis-unfiled) > .axis-body');
      const r = dst.getBoundingClientRect();
      const dt = new DataTransfer();
      const x = r.left + 8;
      const y = r.bottom - 2;
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      const markedAppend = dst.classList.contains('drop-append-target');
      dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      await new Promise((res) => requestAnimationFrame(res));
      return {
        markedAppend,
        parentAfter: TL.store.locate(${JSON.stringify(childId)})?.parentId ?? null,
        rootsAfter: TL.store.activePage().axes[0].nodes.slice(),
      };
    `);

    assert.strictEqual(res.markedAppend, true, '拖到轴空白处应高亮 .drop-append-target');
    assert.strictEqual(res.parentAfter, null, '子节点拖回时间轴空白处后 parentId 应为 null');
    assert.strictEqual(
      res.rootsAfter[res.rootsAfter.length - 1],
      childId,
      '回到顶层后应追加到时间轴末尾',
    );
  });

  await suite.check('从 .axis-unfiled 拖入时间轴', async () => {
    const ids = await setupFourNodes(page);
    const unfiledId = await page.evaluate<string>(`
      const u = TL.store.addUnfiled(${JSON.stringify(ids.pageId)});
      TL.store.setField(u, 'title', '未归类待拖入');
      TL.store.select(null);
      return u;
    `);
    await nextFrames(page);

    const res = await page.evaluate<{
      hadUnfiledBox: boolean;
      unfiledCountAfter: number;
      unfiledBoxExistsAfter: boolean;
      locAxisId: string | null;
      locParentId: string | null;
      rootsAfter: string[];
    }>(`
      const hadUnfiledBox = Boolean(document.querySelector('.axis-unfiled'));
      const src = document.querySelector('.axis-unfiled li.node[data-node-id="${unfiledId}"] > .node-card');
      const dst = document.querySelector('.axis:not(.axis-unfiled) > .axis-body');
      const r = dst.getBoundingClientRect();
      const dt = new DataTransfer();
      const x = r.left + 8;
      const y = r.bottom - 2;
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      await new Promise((res) => requestAnimationFrame(res));
      const loc = TL.store.locate(${JSON.stringify(unfiledId)});
      return {
        hadUnfiledBox,
        unfiledCountAfter: TL.store.activePage().unfiled.length,
        unfiledBoxExistsAfter: Boolean(document.querySelector('.axis-unfiled')),
        locAxisId: loc?.axisId ?? null,
        locParentId: loc?.parentId ?? null,
        rootsAfter: TL.store.activePage().axes[0].nodes.slice(),
      };
    `);

    assert.strictEqual(res.hadUnfiledBox, true, '测试前提：应渲染 .axis-unfiled');
    assert.strictEqual(res.unfiledCountAfter, 0, '拖出后 page.unfiled 应为空');
    assert.strictEqual(res.unfiledBoxExistsAfter, false, '清空后 .axis-unfiled 应移除');
    assert.strictEqual(res.locAxisId, ids.axisId, '节点应归入目标时间轴');
    assert.strictEqual(res.locParentId, null);
    assert.strictEqual(res.rootsAfter[res.rootsAfter.length - 1], unfiledId);
  });

  await suite.check('多选整批拖动保序（即使倒序点选仍按文档顺序保持相对顺序）', async () => {
    const ids = await setupFourNodes(page);

    // 故意先选 n2，再 Ctrl+点选 n0，然后拖动 n0 到 n3 之后
    const res = await page.evaluate<{ order: string[] }>(`
      TL.store.select(${JSON.stringify(ids.n2)});
      TL.store.select(${JSON.stringify(ids.n0)}, null, { additive: true });
      await new Promise((r) => requestAnimationFrame(r));

      const src = document.querySelector('li.node[data-node-id="${ids.n0}"] > .node-card');
      const dst = document.querySelector('li.node[data-node-id="${ids.n3}"] > .node-card');
      const r = dst.getBoundingClientRect();
      const dt = new DataTransfer();
      const x = r.left + r.width / 2;
      const y = r.top + r.height * 0.9;
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      await new Promise((r) => requestAnimationFrame(r));
      return { order: TL.store.activePage().axes[0].nodes.slice() };
    `);

    assert.deepStrictEqual(
      res.order,
      [ids.n1, ids.n3, ids.n0, ids.n2],
      '多选整批拖动应按文档原顺序保持 [n0, n2] 相对顺序',
    );
  });

  await suite.check('禁止把父节点拖进自己的子孙（防环）', async () => {
    const ids = await setupFourNodes(page);
    const tree = await page.evaluate<{ child: string; grand: string }>(`
      const child = TL.store.addChild(${JSON.stringify(ids.n0)});
      TL.store.setField(child, 'title', '子');
      const grand = TL.store.addChild(child);
      TL.store.setField(grand, 'title', '孙');
      TL.store.select(null);
      return { child, grand };
    `);
    await nextFrames(page);

    const res = await page.evaluate<{
      childInsideMarked: boolean;
      childEdgeMarked: boolean;
      grandInsideMarked: boolean;
      grandEdgeMarked: boolean;
      childParent: string | null;
      grandParent: string | null;
    }>(`
      const src = document.querySelector('li.node[data-node-id="${ids.n0}"] > .node-card');
      const childCard = document.querySelector('li.node[data-node-id="${tree.child}"] > .node-card');
      const grandCard = document.querySelector('li.node[data-node-id="${tree.grand}"] > .node-card');
      const cr = childCard.getBoundingClientRect();
      const gr = grandCard.getBoundingClientRect();
      const dt = new DataTransfer();

      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));

      childCard.dispatchEvent(new DragEvent('dragover', {
        bubbles: true, cancelable: true, dataTransfer: dt,
        clientX: cr.left + cr.width / 2, clientY: cr.top + cr.height / 2,
      }));
      const childInsideMarked = childCard.classList.contains('drop-inside');

      childCard.dispatchEvent(new DragEvent('dragover', {
        bubbles: true, cancelable: true, dataTransfer: dt,
        clientX: cr.left + cr.width / 2, clientY: cr.top + 2,
      }));
      const childEdgeMarked =
        childCard.classList.contains('drop-before') || childCard.classList.contains('drop-after');

      grandCard.dispatchEvent(new DragEvent('dragover', {
        bubbles: true, cancelable: true, dataTransfer: dt,
        clientX: gr.left + gr.width / 2, clientY: gr.top + gr.height / 2,
      }));
      const grandInsideMarked = grandCard.classList.contains('drop-inside');

      grandCard.dispatchEvent(new DragEvent('dragover', {
        bubbles: true, cancelable: true, dataTransfer: dt,
        clientX: gr.left + gr.width / 2, clientY: gr.top + 2,
      }));
      const grandEdgeMarked =
        grandCard.classList.contains('drop-before') || grandCard.classList.contains('drop-after');

      grandCard.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: dt,
        clientX: gr.left + gr.width / 2, clientY: gr.top + gr.height / 2,
      }));
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));

      return {
        childInsideMarked,
        childEdgeMarked,
        grandInsideMarked,
        grandEdgeMarked,
        childParent: TL.store.locate(${JSON.stringify(tree.child)})?.parentId ?? null,
        grandParent: TL.store.locate(${JSON.stringify(tree.grand)})?.parentId ?? null,
      };
    `);

    assert.strictEqual(res.childInsideMarked, false, '不允许拖进自己子节点内部');
    assert.strictEqual(res.childEdgeMarked, false, '不允许插到自己子节点前后');
    assert.strictEqual(res.grandInsideMarked, false, '不允许拖进自己孙节点内部');
    assert.strictEqual(res.grandEdgeMarked, false, '不允许插到自己孙节点前后');
    assert.strictEqual(res.childParent, ids.n0, '防环拦截后原父子结构不变');
    assert.strictEqual(res.grandParent, tree.child, '防环拦截后原祖孙结构不变');
  });

  await suite.check('原位松手（拖到自己或等价原位置）不产生多余撤销步', async () => {
    const ids = await setupFourNodes(page);
    await page.evaluate(`
      TL.store.setField(${JSON.stringify(ids.n0)}, 'title', '基准编辑');
      TL.store.markSaved('file');
      return true;
    `);
    await nextFrames(page);

    const res = await page.evaluate<{
      dirtyAfterSelfDrop: boolean;
      dirtyAfterEquivDrop: boolean;
      orderAfter: string[];
      undoneLabel: string | null;
      titleAfterUndo: string;
    }>(`
      const c0 = document.querySelector('li.node[data-node-id="${ids.n0}"] > .node-card');
      const c1 = document.querySelector('li.node[data-node-id="${ids.n1}"] > .node-card');
      const r0 = c0.getBoundingClientRect();
      const r1 = c1.getBoundingClientRect();

      // 1. 拖到自己身上松手
      const dt1 = new DataTransfer();
      c0.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt1 }));
      c0.dispatchEvent(new DragEvent('dragover', {
        bubbles: true, cancelable: true, dataTransfer: dt1,
        clientX: r0.left + r0.width / 2, clientY: r0.top + r0.height / 2,
      }));
      c0.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: dt1,
        clientX: r0.left + r0.width / 2, clientY: r0.top + r0.height / 2,
      }));
      c0.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt1 }));
      const dirtyAfterSelfDrop = TL.store.isDirty();

      // 2. 拖到紧邻后节点 n1 的 before（即 n0 原位）
      const dt2 = new DataTransfer();
      c0.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      c1.dispatchEvent(new DragEvent('dragover', {
        bubbles: true, cancelable: true, dataTransfer: dt2,
        clientX: r1.left + r1.width / 2, clientY: r1.top + r1.height * 0.1,
      }));
      c1.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: dt2,
        clientX: r1.left + r1.width / 2, clientY: r1.top + r1.height * 0.1,
      }));
      c0.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt2 }));
      const dirtyAfterEquivDrop = TL.store.isDirty();

      const orderAfter = TL.store.activePage().axes[0].nodes.slice();
      const undoneLabel = TL.store.undo();
      return {
        dirtyAfterSelfDrop,
        dirtyAfterEquivDrop,
        orderAfter,
        undoneLabel,
        titleAfterUndo: TL.store.findNode(${JSON.stringify(ids.n0)}).title,
      };
    `);

    assert.strictEqual(res.dirtyAfterSelfDrop, false, '拖到自己身上不应标脏');
    assert.strictEqual(res.dirtyAfterEquivDrop, false, '拖到等价原位不应标脏');
    assert.deepStrictEqual(res.orderAfter, [ids.n0, ids.n1, ids.n2, ids.n3]);
    assert.strictEqual(res.undoneLabel, '修改标题', '撤销栈顶应仍是之前的修改标题，而不是多余移动步');
    assert.strictEqual(res.titleAfterUndo, '节点零');
  });
}

async function setupLongCanvas(page: CdpPage): Promise<void> {
  await page.evaluate(`
    const s = TL.store;
    s.reset();
    const ax = s.activePage().axes[0].id;
    for (let i = 0; i < 40; i++) {
      const id = s.addNodeToAxis(ax);
      s.setField(id, 'title', '长列表节点 ' + i);
    }
    s.select(null);
    return true;
  `);
  await nextFrames(page);
}

async function runAutoScrollSection(
  suite: ReturnType<typeof createSuite>,
  page: CdpPage,
): Promise<void> {
  await suite.check('拖动靠近 .canvas 底边 < 60px 时自动向下滚动', async () => {
    await setupLongCanvas(page);

    const res = await page.evaluate<{
      scrollable: boolean;
      before: number;
      after: number;
    }>(`
      const canvas = document.getElementById('canvas');
      canvas.scrollTop = 0;
      await new Promise((r) => requestAnimationFrame(r));
      const card = document.querySelector('.node-card');
      const rect = canvas.getBoundingClientRect();
      const dt = new DataTransfer();
      const before = canvas.scrollTop;

      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      for (let i = 0; i < 25; i++) {
        card.dispatchEvent(new DragEvent('dragover', {
          bubbles: true, cancelable: true, dataTransfer: dt,
          clientX: rect.left + 200, clientY: rect.bottom - 20,
        }));
        await new Promise((r) => requestAnimationFrame(r));
      }
      card.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      return {
        scrollable: canvas.scrollHeight > canvas.clientHeight,
        before,
        after: canvas.scrollTop,
      };
    `);

    assert.strictEqual(res.scrollable, true, '测试前提：超长画布应可纵向滚动');
    assert.ok(res.after > res.before, `靠近底边 <60px 应向下滚动：${res.before} -> ${res.after}`);
  });

  await suite.check('拖动靠近 .canvas 顶边 < 60px 时自动向上滚动', async () => {
    const res = await page.evaluate<{ before: number; after: number }>(`
      const canvas = document.getElementById('canvas');
      canvas.scrollTop = 600;
      await new Promise((r) => requestAnimationFrame(r));
      const card = document.querySelector('.node-card');
      const rect = canvas.getBoundingClientRect();
      const dt = new DataTransfer();
      const before = canvas.scrollTop;

      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      for (let i = 0; i < 25; i++) {
        card.dispatchEvent(new DragEvent('dragover', {
          bubbles: true, cancelable: true, dataTransfer: dt,
          clientX: rect.left + 200, clientY: rect.top + 20,
        }));
        await new Promise((r) => requestAnimationFrame(r));
      }
      card.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      return { before, after: canvas.scrollTop };
    `);

    assert.ok(res.after < res.before, `靠近顶边 <60px 应向上滚动：${res.before} -> ${res.after}`);
  });

  await suite.check('移回中间区域后立即停止自动滚动，且全程在中间区不滚动', async () => {
    await setupLongCanvas(page);

    const res = await page.evaluate<{
      rolledNearBottom: number;
      atMiddleStart: number;
      atMiddleLater: number;
      plainBefore: number;
      plainAfter: number;
    }>(`
      const canvas = document.getElementById('canvas');
      canvas.scrollTop = 0;
      await new Promise((r) => requestAnimationFrame(r));
      const card = document.querySelector('.node-card');
      const rect = canvas.getBoundingClientRect();
      const dt = new DataTransfer();

      // 先在底边触发自动滚动
      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      for (let i = 0; i < 10; i++) {
        card.dispatchEvent(new DragEvent('dragover', {
          bubbles: true, cancelable: true, dataTransfer: dt,
          clientX: rect.left + 200, clientY: rect.bottom - 20,
        }));
        await new Promise((r) => requestAnimationFrame(r));
      }
      const rolledNearBottom = canvas.scrollTop;

      // 移回画布中间区域（不松手）：应立即停止滚动
      canvas.dispatchEvent(new DragEvent('dragover', {
        bubbles: true, cancelable: true, dataTransfer: dt,
        clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
      }));
      await new Promise((r) => requestAnimationFrame(r));
      const atMiddleStart = canvas.scrollTop;
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => requestAnimationFrame(r));
      }
      const atMiddleLater = canvas.scrollTop;
      card.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));

      // 直接在中间区域拖动也不触发滚动
      canvas.scrollTop = 300;
      await new Promise((r) => requestAnimationFrame(r));
      const plainBefore = canvas.scrollTop;
      const dt2 = new DataTransfer();
      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      for (let i = 0; i < 12; i++) {
        canvas.dispatchEvent(new DragEvent('dragover', {
          bubbles: true, cancelable: true, dataTransfer: dt2,
          clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
        }));
        await new Promise((r) => requestAnimationFrame(r));
      }
      const plainAfter = canvas.scrollTop;
      card.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt2 }));

      return { rolledNearBottom, atMiddleStart, atMiddleLater, plainBefore, plainAfter };
    `);

    assert.ok(res.rolledNearBottom > 0, '靠近底边时应先滚动起来');
    assert.strictEqual(res.atMiddleLater, res.atMiddleStart, '移回中间区域后应立即停止滚动');
    assert.strictEqual(res.plainAfter, res.plainBefore, '指针始终在中间区域时不该滚动');
  });

  await suite.check('松手 dragend 后立即停止自动滚动', async () => {
    await setupLongCanvas(page);

    const res = await page.evaluate<{
      stopped: number;
      later: number;
    }>(`
      const canvas = document.getElementById('canvas');
      canvas.scrollTop = 0;
      await new Promise((r) => requestAnimationFrame(r));
      const card = document.querySelector('.node-card');
      const rect = canvas.getBoundingClientRect();
      const dt = new DataTransfer();

      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      for (let i = 0; i < 10; i++) {
        card.dispatchEvent(new DragEvent('dragover', {
          bubbles: true, cancelable: true, dataTransfer: dt,
          clientX: rect.left + 200, clientY: rect.bottom - 20,
        }));
        await new Promise((r) => requestAnimationFrame(r));
      }
      card.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      await new Promise((r) => requestAnimationFrame(r));
      const stopped = canvas.scrollTop;
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => requestAnimationFrame(r));
      }
      return { stopped, later: canvas.scrollTop };
    `);

    assert.ok(res.stopped > 0, '松手前应已发生自动滚动');
    assert.strictEqual(res.later, res.stopped, 'dragend 松手后不应继续滚动');
  });
}

async function main(): Promise<void> {
  const suite = createSuite('e2e-dnd');
  const browser = await launch();

  try {
    const page = await browser.newPage(DIST_INDEX_URL);
    const ui = attachBrowser(browser, page);
    await ui.waitFor('Boolean(window.TL)', '等待应用挂载 TL');

    await suite.section('sort', () => runSortSection(suite, page));
    await suite.section('autoscroll', () => runAutoScrollSection(suite, page));

    await suite.check('全程零控制台错误与未捕获异常', () => {
      assert.strictEqual(page.errors.length, 0, `发现异常：${page.errors.join(' | ')}`);
    });
  } finally {
    await browser.close();
  }

  suite.finish();
}

await main();
