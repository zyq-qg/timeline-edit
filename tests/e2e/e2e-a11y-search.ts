/* 阶段 3 E2E 测试：键盘可达与 roving tabindex、同级排序与撤销、按钮/输入框按键作用域隔离、全局跨页搜索。
 *   node tests/e2e/e2e-a11y-search.ts
 *   node tests/e2e/e2e-a11y-search.ts --section=a11y,sort,scope,search */

import assert from 'node:assert/strict';
import { launch } from '../harness/cdp.ts';
import {
  DIST_INDEX_URL,
  attachBrowser,
  createSuite,
  sleep,
} from '../harness/helpers.ts';

const suite = createSuite('e2e-a11y-search');

const browser = await launch({});
try {
  const page = await browser.newPage(DIST_INDEX_URL);
  const helper = attachBrowser(browser, page);

  const setupMultiPage = async (): Promise<{
    p1: string;
    p2: string;
    ax1: string;
    a: string;
    a1: string;
    b: string;
    c: string;
    p2Root: string;
    p2Mid: string;
    p2Deep: string;
  }> =>
    page.evaluate(`
      const s = TL.store;
      s.reset();
      const p1 = s.activePage().id;
      const ax1 = s.activePage().axes[0].id;

      const a = s.addNodeToAxis(ax1);
      s.setField(a, 'title', '开场镜头');
      s.setField(a, 'time', '2026-03-01 09:30');
      s.setField(a, 'body', '清晨的阳光照在木地板上');

      const a1 = s.addChild(a);
      s.setField(a1, 'title', '特写镜头');
      s.setField(a1, 'body', '咖啡杯的特写');

      const b = s.addNodeToAxis(ax1);
      s.setField(b, 'title', '转场');
      s.setField(b, 'time', '2026-03-02');
      s.setField(b, 'body', '节奏加快的片段');

      const c = s.addNodeToAxis(ax1);
      s.setField(c, 'title', '结尾');
      s.addLink(c, { type: 'web', target: 'https://example.com', label: '参考资料' });

      // 第二页：构造双层折叠深处目标 + 一个同关键词前置结果用于验证 ArrowDown + Enter
      const p2 = s.addPage('第二页');
      const ax2 = s.findPage(p2).axes[0].id;
      const p2Other = s.addNodeToAxis(ax2);
      s.setField(p2Other, 'title', '星标概览');
      s.setField(p2Other, 'body', '跨页汇总说明');

      const p2Root = s.addNodeToAxis(ax2);
      s.setField(p2Root, 'title', '第二页主干');
      const p2Mid = s.addChild(p2Root);
      s.setField(p2Mid, 'title', '中层分组');
      const p2Deep = s.addChild(p2Mid);
      s.setField(p2Deep, 'title', '星标深层目标');
      s.setField(p2Deep, 'time', '2026-12-21');
      s.setField(p2Deep, 'body', '跨页密室线索');
      s.addLink(p2Deep, { type: 'web', target: 'https://example.org/clue', label: '线索附件' });

      s.toggleCollapse(p2Mid);
      s.toggleCollapse(p2Root);

      s.setActivePage(p1);
      s.select(a);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return { p1, p2, ax1, a, a1, b, c, p2Root, p2Mid, p2Deep };
    `);

  /* ================================================================= */
  /* 1. a11y：tree / treeitem / roving tabindex / 方向键 / 滚入视野      */
  /* ================================================================= */
  await suite.section('a11y', async () => {
    await suite.check('#canvas 具有 role="tree"，.node-card 具有 role="treeitem" 与 aria-selected 及 roving tabindex', async () => {
      const ids = await setupMultiPage();
      const res = await page.evaluate<{
        canvasRole: string | null;
        allTreeItem: boolean;
        allAriaSelectedValid: boolean;
        singleZeroCount: number;
        singleZeroIsA: boolean;
        singleSelectedAttr: string | null;
        multiZeroCount: number;
        multiZeroIsB: boolean;
        multiSelectedCount: number;
        totalCards: number;
      }>(`
        const s = TL.store;
        const canvas = document.getElementById('canvas');
        const cards = Array.from(canvas.querySelectorAll('.node-card'));
        const singleZeros = cards.filter(c => c.getAttribute('tabindex') === '0');
        const singleCardA = canvas.querySelector('li.node[data-node-id="${ids.a}"] > .node-card');

        // 多选时仍只有主选中卡 tabindex === 0，其余全为 -1
        s.select(${JSON.stringify(ids.b)}, null, { additive: true });
        await new Promise(r => requestAnimationFrame(r));
        const cardsAfterMulti = Array.from(canvas.querySelectorAll('.node-card'));
        const multiZeros = cardsAfterMulti.filter(c => c.getAttribute('tabindex') === '0');
        const multiSelected = cardsAfterMulti.filter(c => c.getAttribute('aria-selected') === 'true');

        return {
          canvasRole: canvas.getAttribute('role'),
          allTreeItem: cardsAfterMulti.every(c => c.getAttribute('role') === 'treeitem'),
          allAriaSelectedValid: cardsAfterMulti.every(c => {
            const v = c.getAttribute('aria-selected');
            return v === 'true' || v === 'false';
          }),
          singleZeroCount: singleZeros.length,
          singleZeroIsA: singleZeros[0] === singleCardA,
          singleSelectedAttr: singleCardA?.getAttribute('aria-selected') ?? null,
          multiZeroCount: multiZeros.length,
          multiZeroIsB: multiZeros[0]?.dataset.nodeId === ${JSON.stringify(ids.b)},
          multiSelectedCount: multiSelected.length,
          totalCards: cardsAfterMulti.length,
        };
      `);
      assert.strictEqual(res.canvasRole, 'tree');
      assert.strictEqual(res.allTreeItem, true);
      assert.strictEqual(res.allAriaSelectedValid, true);
      assert.ok(res.totalCards >= 4);
      assert.strictEqual(res.singleZeroCount, 1);
      assert.strictEqual(res.singleZeroIsA, true);
      assert.strictEqual(res.singleSelectedAttr, 'true');
      assert.strictEqual(res.multiZeroCount, 1, '多选时全画布也只能有一个 tabindex=0');
      assert.strictEqual(res.multiZeroIsB, true, 'tabindex=0 必须落在主选中卡上');
      assert.strictEqual(res.multiSelectedCount, 2);
    });

    await suite.check('焦点在画布时 ArrowDown/ArrowUp/Home/End 按显示顺序移动选中与焦点，到首尾给出 Toast', async () => {
      await setupMultiPage();
      const order = await page.evaluate<string[]>(`
        const s = TL.store;
        const order = s.pageOrder();
        s.select(order[0]);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const firstCard = document.querySelector('li.node[data-node-id="' + order[0] + '"] > .node-card');
        firstCard.focus();
        return order;
      `);

      // 首节点按 ArrowUp -> 边界 Toast
      await helper.key('ArrowUp', 'ArrowUp', 38);
      const topBoundary = await page.evaluate<{ sel: string | null; toast: string }>(`
        return {
          sel: TL.store.selection.nodeId,
          toast: document.getElementById('toast')?.textContent ?? '',
        };
      `);
      assert.strictEqual(topBoundary.sel, order[0]);
      assert.match(topBoundary.toast, /第一个节点/);

      // ArrowDown 移到第二个并同步焦点
      await helper.key('ArrowDown', 'ArrowDown', 40);
      const afterDown = await page.evaluate<{ sel: string | null; activeNode: string | null }>(`
        const ae = document.activeElement;
        return {
          sel: TL.store.selection.nodeId,
          activeNode: ae instanceof HTMLElement ? (ae.dataset.nodeId ?? null) : null,
        };
      `);
      assert.strictEqual(afterDown.sel, order[1]);
      assert.strictEqual(afterDown.activeNode, order[1]);

      // End 跳到末尾并同步焦点
      await helper.key('End', 'End', 35);
      const atEnd = await page.evaluate<{ sel: string | null; activeNode: string | null }>(`
        const ae = document.activeElement;
        return {
          sel: TL.store.selection.nodeId,
          activeNode: ae instanceof HTMLElement ? (ae.dataset.nodeId ?? null) : null,
        };
      `);
      assert.strictEqual(atEnd.sel, order[order.length - 1]);
      assert.strictEqual(atEnd.activeNode, order[order.length - 1]);

      // 末节点再按 ArrowDown -> 边界 Toast
      await helper.key('ArrowDown', 'ArrowDown', 40);
      const bottomBoundary = await page.evaluate<{ sel: string | null; toast: string }>(`
        return {
          sel: TL.store.selection.nodeId,
          toast: document.getElementById('toast')?.textContent ?? '',
        };
      `);
      assert.strictEqual(bottomBoundary.sel, order[order.length - 1]);
      assert.match(bottomBoundary.toast, /最后一个节点/);

      // Home 回到首个并同步焦点
      await helper.key('Home', 'Home', 36);
      const atHome = await page.evaluate<{ sel: string | null; activeNode: string | null }>(`
        const ae = document.activeElement;
        return {
          sel: TL.store.selection.nodeId,
          activeNode: ae instanceof HTMLElement ? (ae.dataset.nodeId ?? null) : null,
        };
      `);
      assert.strictEqual(atHome.sel, order[0]);
      assert.strictEqual(atHome.activeNode, order[0]);
    });

    await suite.check('长轴末尾新建节点自动滚入画布可视区域', async () => {
      await page.evaluate(`
        const s = TL.store;
        s.reset();
        const ax = s.activePage().axes[0].id;
        s.batch('铺设长轴', () => {
          for (let i = 0; i < 40; i++) {
            const id = s.addNodeToAxis(ax);
            s.setField(id, 'title', '节点 ' + i);
          }
        });
        s.select(null);
        const c = document.getElementById('canvas');
        c.scrollTop = 0;
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return true;
      `);
      await helper.click('.axis-add');
      await sleep(160);
      const res = await page.evaluate<{ inView: boolean; scrollTop: number }>(`
        const c = document.getElementById('canvas');
        const newId = TL.store.selection.nodeId;
        const card = document.querySelector('li.node[data-node-id="' + newId + '"] > .node-card');
        const r = card.getBoundingClientRect();
        const cr = c.getBoundingClientRect();
        return {
          inView: r.top >= cr.top && r.bottom <= cr.bottom,
          scrollTop: c.scrollTop,
        };
      `);
      assert.strictEqual(res.inView, true, '新建节点卡片应滚入画布可视区域');
      assert.ok(res.scrollTop > 0, `画布应发生向下滚动，实际 scrollTop=${res.scrollTop}`);
    });

    assert.deepStrictEqual(page.errors, [], 'a11y 节不应产生页面错误');
  });

  /* ================================================================= */
  /* 2. sort：Alt+ArrowUp / Alt+ArrowDown 同级移动、越界 Toast、Ctrl+Z */
  /* ================================================================= */
  await suite.section('sort', async () => {
    await suite.check('Alt+ArrowDown / Alt+ArrowUp 单选同级上下移动、边界 Toast 与 Ctrl+Z 撤销', async () => {
      const ids = await setupMultiPage();
      const res = await page.evaluate<{
        afterDown: string[];
        afterUp: string[];
        boundarySame: boolean;
        boundaryToast: string;
        afterCtrlZ: string[];
      }>(`
        const s = TL.store;
        const ax = ${JSON.stringify(ids.ax1)};
        const initial = s.findAxis(ax).axis.nodes.slice();
        s.select(initial[0]);
        document.activeElement && document.activeElement.blur();

        // 越界上移 -> 不动并给出 Toast
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
        await new Promise(r => requestAnimationFrame(r));
        const boundarySame = JSON.stringify(s.findAxis(ax).axis.nodes) === JSON.stringify(initial);
        const boundaryToast = document.getElementById('toast')?.textContent ?? '';

        // Alt+ArrowDown 下移一位
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }));
        await new Promise(r => requestAnimationFrame(r));
        const afterDown = s.findAxis(ax).axis.nodes.slice();

        // Ctrl+Z 撤销回到原序
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        await new Promise(r => requestAnimationFrame(r));
        const afterCtrlZ = s.findAxis(ax).axis.nodes.slice();

        // 选中第二个后 Alt+ArrowUp 上移一位
        s.select(initial[1]);
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
        await new Promise(r => requestAnimationFrame(r));
        const afterUp = s.findAxis(ax).axis.nodes.slice();

        return { afterDown, afterUp, boundarySame, boundaryToast, afterCtrlZ };
      `);
      assert.strictEqual(res.boundarySame, true);
      assert.match(res.boundaryToast, /最前面/);
      assert.deepStrictEqual(res.afterDown, [ids.b, ids.a, ids.c]);
      assert.deepStrictEqual(res.afterCtrlZ, [ids.a, ids.b, ids.c]);
      assert.deepStrictEqual(res.afterUp, [ids.b, ids.a, ids.c]);
    });

    await suite.check('同容器多选整批 Alt+ArrowDown / Alt+ArrowUp 移动保持相对顺序，末位越界给 Toast', async () => {
      const ids = await setupMultiPage();
      const res = await page.evaluate<{
        afterBatchDown: string[];
        bottomToast: string;
        afterBatchUp: string[];
      }>(`
        const s = TL.store;
        const ax = ${JSON.stringify(ids.ax1)};
        s.select(${JSON.stringify(ids.a)});
        s.select(${JSON.stringify(ids.b)}, null, { additive: true });
        document.activeElement && document.activeElement.blur();

        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }));
        await new Promise(r => requestAnimationFrame(r));
        const afterBatchDown = s.findAxis(ax).axis.nodes.slice();

        // 已在末尾再 Alt+ArrowDown -> Toast
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }));
        await new Promise(r => requestAnimationFrame(r));
        const bottomToast = document.getElementById('toast')?.textContent ?? '';

        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
        await new Promise(r => requestAnimationFrame(r));
        const afterBatchUp = s.findAxis(ax).axis.nodes.slice();

        return { afterBatchDown, bottomToast, afterBatchUp };
      `);
      assert.deepStrictEqual(res.afterBatchDown, [ids.c, ids.a, ids.b]);
      assert.match(res.bottomToast, /最后面/);
      assert.deepStrictEqual(res.afterBatchUp, [ids.a, ids.b, ids.c]);
    });

    assert.deepStrictEqual(page.errors, [], 'sort 节不应产生页面错误');
  });

  /* ================================================================= */
  /* 3. scope：按钮/输入框作用域隔离与全局撤销透传                    */
  /* ================================================================= */
  await suite.section('scope', async () => {
    await suite.check('焦点在顶栏/面板 BUTTON 上按 Enter/Tab/Delete 不误新增或误删，按 Ctrl+Z 正常触发撤销', async () => {
      const ids = await setupMultiPage();
      const res = await page.evaluate<{
        countAfterTopbarKeys: number;
        countAfterPanelBtnKeys: number;
        titleBeforeUndo: string;
        titleAfterCtrlZOnBtn: string;
        countBefore: number;
      }>(`
        const s = TL.store;
        s.select(${JSON.stringify(ids.a)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        // 先制造一次可撤销的修改，便于验证在按钮上 Ctrl+Z 照常生效
        s.setField(${JSON.stringify(ids.a)}, 'title', '待撤销标题', 'action');
        const titleBeforeUndo = s.findNode(${JSON.stringify(ids.a)}).title;
        const countBefore = s.nodeCount();

        // 1. 焦点在顶栏 BUTTON
        const topBtn = document.getElementById('btn-vertical');
        topBtn.focus();
        for (const k of ['Enter', 'Tab', 'Delete']) {
          topBtn.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
        }
        await new Promise(r => requestAnimationFrame(r));
        const countAfterTopbarKeys = s.nodeCount();

        // 2. 焦点在面板 BUTTON（如「＋ 链接」）
        const panelBtn = Array.from(document.querySelectorAll('#panel button')).find(b => b.textContent === '＋ 链接');
        panelBtn.focus();
        for (const k of ['Enter', 'Tab', 'Delete']) {
          panelBtn.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
        }
        await new Promise(r => requestAnimationFrame(r));
        const countAfterPanelBtnKeys = s.nodeCount();

        // 3. 在 BUTTON 上按 Ctrl+Z 应照常触发撤销
        topBtn.focus();
        topBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        await new Promise(r => requestAnimationFrame(r));
        const titleAfterCtrlZOnBtn = s.findNode(${JSON.stringify(ids.a)}).title;

        return {
          countBefore,
          countAfterTopbarKeys,
          countAfterPanelBtnKeys,
          titleBeforeUndo,
          titleAfterCtrlZOnBtn,
        };
      `);
      assert.strictEqual(res.countAfterTopbarKeys, res.countBefore);
      assert.strictEqual(res.countAfterPanelBtnKeys, res.countBefore);
      assert.strictEqual(res.titleBeforeUndo, '待撤销标题');
      assert.strictEqual(res.titleAfterCtrlZOnBtn, '开场镜头');
    });

    await suite.check('焦点在面板输入框/文本域内按 Delete / Enter / ArrowUp 不触发画布删改或导航', async () => {
      const ids = await setupMultiPage();
      const res = await page.evaluate<{
        countBefore: number;
        countAfter: number;
        selectedBefore: string | null;
        selectedAfter: string | null;
        arrowUpPrevented: boolean;
        deletePrevented: boolean;
      }>(`
        const s = TL.store;
        s.select(${JSON.stringify(ids.b)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const countBefore = s.nodeCount();
        const selectedBefore = s.selection.nodeId;

        const bodyArea = document.querySelector('#panel textarea[data-field="body"]');
        bodyArea.focus();
        bodyArea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

        const titleInput = document.querySelector('#panel input[data-field="title"]');
        titleInput.focus();
        const delEv = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
        const upEv = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
        titleInput.dispatchEvent(delEv);
        titleInput.dispatchEvent(upEv);
        await new Promise(r => requestAnimationFrame(r));

        return {
          countBefore,
          countAfter: s.nodeCount(),
          selectedBefore,
          selectedAfter: s.selection.nodeId,
          arrowUpPrevented: upEv.defaultPrevented,
          deletePrevented: delEv.defaultPrevented,
        };
      `);
      assert.strictEqual(res.countAfter, res.countBefore, '输入框内 Delete/Enter 不得增删节点');
      assert.strictEqual(res.selectedAfter, res.selectedBefore, '输入框内 ArrowUp 不得移动画布选中');
      assert.strictEqual(res.arrowUpPrevented, false);
      assert.strictEqual(res.deletePrevented, false);
    });

    assert.deepStrictEqual(page.errors, [], 'scope 节不应产生页面错误');
  });

  /* ================================================================= */
  /* 4. search：Ctrl+K / Ctrl+F / 多关键词 / 范围 / 深处跨页跳转 / Esc  */
  /* ================================================================= */
  await suite.section('search', async () => {
    await suite.check('Ctrl+K 与 Ctrl+F 均能打开搜索框并聚焦输入框，Esc 关闭并归还焦点', async () => {
      const ids = await setupMultiPage();
      const res = await page.evaluate<{
        openByK: boolean;
        inputFocusedOnK: boolean;
        closedByEsc: boolean;
        focusRestored: boolean;
        ctrlFPrevented: boolean;
        openByF: boolean;
      }>(`
        const s = TL.store;
        s.select(${JSON.stringify(ids.a)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const cardA = document.querySelector('li.node[data-node-id="${ids.a}"] > .node-card');
        cardA.focus();

        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
        await new Promise(r => requestAnimationFrame(r));
        const openByK = Boolean(document.querySelector('.search-box'));
        const inputFocusedOnK = Boolean(document.activeElement?.classList.contains('search-input'));

        const input = document.querySelector('.search-input');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await new Promise(r => requestAnimationFrame(r));
        const closedByEsc = !document.querySelector('.search-box');
        const focusRestored = document.activeElement === cardA;

        const evF = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true });
        document.body.dispatchEvent(evF);
        await new Promise(r => requestAnimationFrame(r));
        const openByF = Boolean(document.querySelector('.search-box'));
        TL.search.close();

        return {
          openByK,
          inputFocusedOnK,
          closedByEsc,
          focusRestored,
          ctrlFPrevented: evF.defaultPrevented,
          openByF,
        };
      `);
      assert.strictEqual(res.openByK, true);
      assert.strictEqual(res.inputFocusedOnK, true);
      assert.strictEqual(res.closedByEsc, true);
      assert.strictEqual(res.focusRestored, true, 'Esc 关闭后应归还焦点到打开前的元素');
      assert.strictEqual(res.ctrlFPrevented, true);
      assert.strictEqual(res.openByF, true);
    });

    await suite.check('多关键词跨字段命中与「全部页面 / 当前页面」范围切换', async () => {
      await setupMultiPage();
      const res = await page.evaluate<{
        crossFieldTitles: string[];
        crossFieldLabel: string;
        allPageTitles: string[];
        currentPageTitles: string[];
        emptyHint: string;
      }>(`
        TL.search.open();
        await new Promise(r => requestAnimationFrame(r));
        const input = document.querySelector('.search-input');

        // 标题「开场」 + 正文「地板」跨字段 AND 命中
        input.value = '开场 地板';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));
        const crossFieldTitles = Array.from(document.querySelectorAll('.search-item-title')).map(el => el.textContent ?? '');
        const crossFieldLabel = document.querySelector('.search-item-fields')?.textContent ?? '';

        // 默认「全部页面」可搜到第二页节点
        input.value = '星标';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));
        const allPageTitles = Array.from(document.querySelectorAll('.search-item-title')).map(el => el.textContent ?? '');

        // 切换「当前页面」后第二页节点不可见
        const pageScopeBtn = Array.from(document.querySelectorAll('.search-head .seg-btn')).find(b => b.dataset.scope === 'page');
        pageScopeBtn.click();
        await new Promise(r => requestAnimationFrame(r));
        const currentPageTitles = Array.from(document.querySelectorAll('.search-item-title')).map(el => el.textContent ?? '');
        const emptyHint = document.querySelector('.search-empty')?.textContent ?? '';

        // 切回「全部页面」并关闭，恢复默认范围
        const allScopeBtn = Array.from(document.querySelectorAll('.search-head .seg-btn')).find(b => b.dataset.scope === 'all');
        allScopeBtn.click();
        TL.search.close();

        return { crossFieldTitles, crossFieldLabel, allPageTitles, currentPageTitles, emptyHint };
      `);
      assert.deepStrictEqual(res.crossFieldTitles, ['开场镜头']);
      assert.match(res.crossFieldLabel, /标题/);
      assert.match(res.crossFieldLabel, /正文/);
      assert.deepStrictEqual(res.allPageTitles, ['星标概览', '星标深层目标']);
      assert.deepStrictEqual(res.currentPageTitles, []);
      assert.match(res.emptyHint, /没有匹配/);
    });

    await suite.check('ArrowDown + Enter 跳转到跨页被多层折叠深处的目标节点（自动切页、展开折叠祖先、选中并滚入视野）', async () => {
      const ids = await setupMultiPage();
      const res = await page.evaluate<{
        activeIndexAfterDown: number;
        closed: boolean;
        activePage: string;
        rootCollapsed: boolean;
        midCollapsed: boolean;
        selectedId: string | null;
        inView: boolean;
      }>(`
        const s = TL.store;
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
        await new Promise(r => requestAnimationFrame(r));

        const input = document.querySelector('.search-input');
        input.value = '星标';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));

        // 命中 ['星标概览', '星标深层目标']，按一次 ArrowDown 高亮第二条
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
        await new Promise(r => requestAnimationFrame(r));
        const activeIndexAfterDown = Array.from(document.querySelectorAll('.search-item'))
          .findIndex(el => el.classList.contains('is-active'));

        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await new Promise(r => setTimeout(r, 150));

        const canvas = document.getElementById('canvas');
        const card = canvas.querySelector('li.node[data-node-id="${ids.p2Deep}"] > .node-card');
        const cr = canvas.getBoundingClientRect();
        const r = card ? card.getBoundingClientRect() : null;

        return {
          activeIndexAfterDown,
          closed: !document.querySelector('.search-box'),
          activePage: s.viewState.activePage,
          rootCollapsed: s.isCollapsed(${JSON.stringify(ids.p2Root)}),
          midCollapsed: s.isCollapsed(${JSON.stringify(ids.p2Mid)}),
          selectedId: s.selection.nodeId,
          inView: Boolean(r && r.top >= cr.top && r.bottom <= cr.bottom),
        };
      `);
      assert.strictEqual(res.activeIndexAfterDown, 1);
      assert.strictEqual(res.closed, true);
      assert.strictEqual(res.activePage, ids.p2, '应自动切换到第二页');
      assert.strictEqual(res.rootCollapsed, false, '外层折叠祖先应自动展开');
      assert.strictEqual(res.midCollapsed, false, '内层折叠祖先应自动展开');
      assert.strictEqual(res.selectedId, ids.p2Deep, '应选中深层目标节点');
      assert.strictEqual(res.inView, true, '深层目标节点应滚入画布可视区域');
    });

    assert.deepStrictEqual(page.errors, [], 'search 节不应产生页面错误');
  });

  suite.finish();
} finally {
  await browser.close();
}
