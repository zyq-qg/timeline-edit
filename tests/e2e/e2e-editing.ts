/* 第 3 阶段 E2E：节点编辑、改名保护、多选复制剪切、五级粘贴分流、分级删除保护与四类右键菜单。
 *   node tests/e2e/e2e-editing.ts
 *   node tests/e2e/e2e-editing.ts --section=crud,rename,multiselect,paste,delete,tabs-menus
 */

import assert from 'node:assert/strict';
import { launch, sleep, type CdpBrowser, type CdpPage } from '../harness/cdp.ts';
import {
  attachBrowser,
  createSuite,
  DIST_INDEX_URL,
  type BrowserHelper,
} from '../harness/helpers.ts';

interface LinkSnapshot {
  type: string;
  target: string;
  label: string;
}

interface MenuItemSnapshot {
  label: string;
  disabled: boolean;
  danger: boolean;
}

async function waitForAppReady(hlp: BrowserHelper): Promise<void> {
  await hlp.waitFor('!!(window.TL && TL.store && TL.actions && TL.canvas)', 'TL 初始化');
}

async function nextFrames(page: CdpPage, count = 2): Promise<void> {
  await page.evaluate(
    `for (let i = 0; i < ${count}; i++) {` +
      `  await new Promise((r) => requestAnimationFrame(r));` +
      `} return true;`,
  );
}

async function clickCardWithModifiers(
  page: CdpPage,
  hlp: BrowserHelper,
  nodeId: string,
  modifiers = 0,
): Promise<void> {
  const p = await hlp.pointOf(`li.node[data-node-id="${nodeId}"] > .node-card`);
  await page.call('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: p.x,
    y: p.y,
    button: 'none',
    buttons: 0,
    modifiers,
  });
  await page.call('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: p.x,
    y: p.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
    modifiers,
  });
  await page.call('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: p.x,
    y: p.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
    modifiers,
  });
  await sleep(60);
}

async function dblclickCardBlank(page: CdpPage, nodeId: string): Promise<void> {
  const p = await page.evaluate<{ x: number; y: number }>(
    `const card = document.querySelector('li.node[data-node-id=' + ${JSON.stringify(nodeId)} + '] > .node-card');` +
      `if (!card) throw new Error('找不到节点卡片');` +
      `const r = card.getBoundingClientRect();` +
      `return { x: Math.round(r.right - 5), y: Math.round(r.bottom - 5) };`,
  );
  await page.call('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: p.x,
    y: p.y,
    button: 'none',
    buttons: 0,
  });
  for (let i = 1; i <= 2; i++) {
    await page.call('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: p.x,
      y: p.y,
      button: 'left',
      buttons: 1,
      clickCount: i,
    });
    await page.call('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: p.x,
      y: p.y,
      button: 'left',
      buttons: 0,
      clickCount: i,
    });
  }
  await sleep(80);
}

async function readMenuItems(page: CdpPage): Promise<MenuItemSnapshot[]> {
  return page.evaluate<MenuItemSnapshot[]>(
    `return Array.from(document.querySelectorAll('.menu .menu-item')).map((btn) => ({` +
      `  label: btn.querySelector('.menu-label')?.textContent ?? '',` +
      `  disabled: btn.disabled,` +
      `  danger: btn.classList.contains('menu-item-danger'),` +
      `}));`,
  );
}

async function clickMenuItem(page: CdpPage, hlp: BrowserHelper, label: string): Promise<void> {
  await hlp.waitFor('!!document.querySelector(".menu")', '右键菜单打开');
  const clicked = await page.evaluate<boolean>(
    `const items = Array.from(document.querySelectorAll('.menu .menu-item'));` +
      `const target = items.find((b) => b.querySelector('.menu-label')?.textContent === ${JSON.stringify(label)});` +
      `if (!target) throw new Error('找不到菜单项：' + ${JSON.stringify(label)});` +
      `if (target.disabled) throw new Error('菜单项处于禁用态：' + ${JSON.stringify(label)});` +
      `target.click(); return true;`,
  );
  assert.strictEqual(clicked, true);
  await nextFrames(page);
}

async function dispatchPasteText(page: CdpPage, text: string): Promise<boolean> {
  const prevented = await page.evaluate<boolean>(
    `const dt = new DataTransfer();` +
      `dt.setData('text/plain', ${JSON.stringify(text)});` +
      `const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });` +
      `document.body.dispatchEvent(ev);` +
      `await new Promise((r) => setTimeout(r, 120));` +
      `return ev.defaultPrevented;`,
  );
  return prevented;
}

async function main(): Promise<void> {
  const browser: CdpBrowser = await launch({});
  const pages: CdpPage[] = [];

  try {
    const page = await browser.newPage(DIST_INDEX_URL);
    pages.push(page);
    const suite = createSuite('e2e-editing');
    const hlp = attachBrowser(browser, page);
    await waitForAppReady(hlp);

    /* ================================================================ *
     * 1. crud: 新建节点、撤销/重做、按钮动态 title、瞬态浏览不污染栈
     * ================================================================ */
    await suite.section('crud', async () => {
      const setupCrud = async (): Promise<{ axisId: string; firstId: string }> => {
        return page.evaluate<{ axisId: string; firstId: string }>(
          `TL.store.reset();` +
            `const axisId = TL.store.activePage().axes[0].id;` +
            `const firstId = TL.store.addNodeToAxis(axisId);` +
            `TL.store.setField(firstId, 'title', '起点');` +
            `TL.store.select(firstId);` +
            `document.activeElement?.blur?.();` +
            `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));` +
            `return { axisId, firstId };`,
        );
      };

      await suite.check('点「＋ 节点」与回车新增同级节点，Tab 新增子节点', async () => {
        await page.evaluate('TL.store.reset(); return true;');
        await nextFrames(page);
        await hlp.click('.axis-add');
        await hlp.waitFor('document.querySelectorAll(".axis-body > .node").length === 1', '第一个节点');
        const afterAxisAdd = await page.evaluate<{
          panelTitle: string;
          undoDisabled: boolean;
          undoTitle: string;
        }>(
          `return {` +
            `  panelTitle: document.querySelector('.panel-title')?.textContent ?? '',` +
            `  undoDisabled: document.getElementById('btn-undo').disabled,` +
            `  undoTitle: document.getElementById('btn-undo').title,` +
            `};`,
        );
        assert.strictEqual(afterAxisAdd.panelTitle, '节点');
        assert.strictEqual(afterAxisAdd.undoDisabled, false);
        assert.match(afterAxisAdd.undoTitle, /撤销「新增节点」/);

        await page.evaluate('document.activeElement?.blur?.(); return true;');
        await hlp.press('Enter');
        await hlp.waitFor('document.querySelectorAll(".axis-body > .node").length === 2', '回车新增同级');
        const afterEnter = await page.evaluate<{
          focusedField: string | undefined;
          rootCount: number;
          secondId: string;
        }>(
          `const roots = TL.store.activePage().axes[0].nodes;` +
            `return {` +
            `  focusedField: document.activeElement?.dataset?.field,` +
            `  rootCount: roots.length,` +
            `  secondId: roots[1] ?? '',` +
            `};`,
        );
        assert.strictEqual(afterEnter.rootCount, 2);
        assert.strictEqual(afterEnter.focusedField, 'title', '回车新增同级后焦点应落入面板标题框');

        await page.evaluate('document.activeElement?.blur?.(); return true;');
        await hlp.press('Tab');
        await hlp.waitFor('document.querySelectorAll(".node-children > .node").length === 1', 'Tab 新增子节点');
        const afterTab = await page.evaluate<{
          parentId: string | null;
          focusedField: string | undefined;
          undoTitle: string;
        }>(
          `const selId = TL.store.selection.nodeId;` +
            `return {` +
            `  parentId: selId ? TL.store.locate(selId)?.parentId ?? null : null,` +
            `  focusedField: document.activeElement?.dataset?.field,` +
            `  undoTitle: document.getElementById('btn-undo').title,` +
            `};`,
        );
        assert.strictEqual(afterTab.parentId, afterEnter.secondId);
        assert.strictEqual(afterTab.focusedField, 'title', 'Tab 新增子节点后焦点应落入面板标题框');
        assert.match(afterTab.undoTitle, /撤销「新增子节点」/);
      });

      await suite.check('撤销与重做：顶栏按钮动态 title 提示与 Toast 文案', async () => {
        const { firstId } = await setupCrud();
        await sleep(550);
        await page.evaluate(
          `TL.store.setField(${JSON.stringify(firstId)}, 'title', '已修改标题'); return true;`,
        );
        await nextFrames(page);
        const beforeUndo = await page.evaluate<{
          undoTitle: string;
          redoDisabled: boolean;
          redoTitle: string;
        }>(
          `return {` +
            `  undoTitle: document.getElementById('btn-undo').title,` +
            `  redoDisabled: document.getElementById('btn-redo').disabled,` +
            `  redoTitle: document.getElementById('btn-redo').title,` +
            `};`,
        );
        assert.match(beforeUndo.undoTitle, /撤销「修改标题」/);
        assert.strictEqual(beforeUndo.redoDisabled, true);

        await hlp.press('z', { ctrlKey: true });
        await nextFrames(page);
        const afterUndo = await page.evaluate<{
          title: string;
          toast: string;
          redoDisabled: boolean;
          redoTitle: string;
        }>(
          `return {` +
            `  title: TL.store.findNode(${JSON.stringify(firstId)})?.title ?? '',` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `  redoDisabled: document.getElementById('btn-redo').disabled,` +
            `  redoTitle: document.getElementById('btn-redo').title,` +
            `};`,
        );
        assert.strictEqual(afterUndo.title, '起点');
        assert.match(afterUndo.toast, /已撤销「修改标题」/);
        assert.strictEqual(afterUndo.redoDisabled, false);
        assert.match(afterUndo.redoTitle, /重做「修改标题」/);

        await hlp.press('y', { ctrlKey: true });
        await nextFrames(page);
        const afterRedo = await page.evaluate<{ title: string; toast: string }>(
          `return {` +
            `  title: TL.store.findNode(${JSON.stringify(firstId)})?.title ?? '',` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `};`,
        );
        assert.strictEqual(afterRedo.title, '已修改标题');
        assert.match(afterRedo.toast, /已重做「修改标题」/);
      });

      await suite.check('瞬态浏览操作（切视图、折叠、切页）不进撤销栈且不清重做栈', async () => {
        const ids = await page.evaluate<{ p1: string; p2: string; rootId: string; childId: string }>(
          `TL.store.reset();` +
            `const p1 = TL.store.activePage().id;` +
            `const ax1 = TL.store.activePage().axes[0].id;` +
            `const rootId = TL.store.addNodeToAxis(ax1);` +
            `TL.store.setField(rootId, 'title', '父节点');` +
            `const childId = TL.store.addChild(rootId);` +
            `TL.store.setField(childId, 'title', '子节点');` +
            `const p2 = TL.store.addPage('第二页');` +
            `TL.store.setActivePage(p1);` +
            `return { p1, p2, rootId, childId };`,
        );
        await sleep(550);
        await page.evaluate(
          `TL.store.setField(${JSON.stringify(ids.rootId)}, 'title', '待重做标题');` +
            `TL.store.undo();` +
            `return true;`,
        );
        await nextFrames(page);

        const beforeTransient = await page.evaluate<{
          canRedo: boolean;
          undoTitle: string;
          redoTitle: string;
        }>(
          `return {` +
            `  canRedo: TL.store.canRedo(),` +
            `  undoTitle: document.getElementById('btn-undo').title,` +
            `  redoTitle: document.getElementById('btn-redo').title,` +
            `};`,
        );
        assert.strictEqual(beforeTransient.canRedo, true);
        assert.match(beforeTransient.redoTitle, /重做「修改标题」/);

        // 1. 切换视图方向
        await hlp.click('#btn-horizontal');
        await hlp.waitFor('TL.store.viewState.view === "horizontal"', '切换横向视图');
        await hlp.click('#btn-vertical');
        await hlp.waitFor('TL.store.viewState.view === "vertical"', '切换回纵向视图');

        // 2. 折叠与展开（v4 折叠状态在 store.viewState / store.isCollapsed）
        await hlp.click(`li.node[data-node-id="${ids.rootId}"] .node-toggle`);
        await hlp.waitFor(`TL.store.isCollapsed(${JSON.stringify(ids.rootId)}) === true`, '折叠子节点');
        await hlp.click(`li.node[data-node-id="${ids.rootId}"] .node-toggle`);
        await hlp.waitFor(`TL.store.isCollapsed(${JSON.stringify(ids.rootId)}) === false`, '展开子节点');

        // 3. 切页再切回
        await hlp.click('#page-tabs .tab:nth-child(2) .tab-label');
        await hlp.waitFor(`TL.store.viewState.activePage === ${JSON.stringify(ids.p2)}`, '切到第二页');
        await hlp.click('#page-tabs .tab:nth-child(1) .tab-label');
        await hlp.waitFor(`TL.store.viewState.activePage === ${JSON.stringify(ids.p1)}`, '切回第一页');

        const afterTransient = await page.evaluate<{
          canRedo: boolean;
          undoTitle: string;
          redoTitle: string;
        }>(
          `return {` +
            `  canRedo: TL.store.canRedo(),` +
            `  undoTitle: document.getElementById('btn-undo').title,` +
            `  redoTitle: document.getElementById('btn-redo').title,` +
            `};`,
        );
        assert.strictEqual(afterTransient.canRedo, true, '瞬态操作不得清空重做栈');
        assert.strictEqual(afterTransient.undoTitle, beforeTransient.undoTitle, '瞬态操作不得进入撤销栈');
        assert.strictEqual(afterTransient.redoTitle, beforeTransient.redoTitle);

        // 重做栈仍能正常回放
        await hlp.click('#btn-redo');
        await nextFrames(page);
        const redoneTitle = await page.evaluate<string>(
          `return TL.store.findNode(${JSON.stringify(ids.rootId)})?.title ?? '';`,
        );
        assert.strictEqual(redoneTitle, '待重做标题');
      });

      await suite.check('节点编辑撤销重做顺序：先建后改再删可一路撤回', async () => {
        const { firstId } = await setupCrud();
        await sleep(550);
        await page.evaluate(
          `TL.store.setField(${JSON.stringify(firstId)}, 'title', '第二版');` +
            `TL.store.deleteNode(${JSON.stringify(firstId)});` +
            `return true;`,
        );
        assert.strictEqual(await page.evaluate<number>('return TL.store.nodeCount();'), 0);

        await hlp.press('z', { ctrlKey: true });
        await nextFrames(page);
        assert.strictEqual(await page.evaluate<number>('return TL.store.nodeCount();'), 1);
        assert.strictEqual(
          await page.evaluate<string>(`return TL.store.findNode(${JSON.stringify(firstId)})?.title ?? '';`),
          '第二版',
        );

        await hlp.press('z', { ctrlKey: true });
        await nextFrames(page);
        assert.strictEqual(
          await page.evaluate<string>(`return TL.store.findNode(${JSON.stringify(firstId)})?.title ?? '';`),
          '起点',
        );
      });
    });

    /* ================================================================ *
     * 2. rename: 双击就地改名范围、提交/取消/自动提交不丢字
     * ================================================================ */
    await suite.section('rename', async () => {
      const setupRename = async (): Promise<{ a: string; b: string }> => {
        return page.evaluate<{ a: string; b: string }>(
          `TL.store.reset();` +
            `const ax = TL.store.activePage().axes[0].id;` +
            `const a = TL.store.addNodeToAxis(ax);` +
            `TL.store.setField(a, 'title', '初始标题');` +
            `TL.store.setField(a, 'body', '正文第一行 正文第二词');` +
            `TL.store.addLink(a, { type: 'web', target: 'https://example.com', label: '示例链接' });` +
            `const b = TL.store.addNodeToAxis(ax);` +
            `TL.store.setField(b, 'title', '第二个节点');` +
            `TL.store.select(a);` +
            `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));` +
            `return { a, b };`,
        );
      };

      await suite.check('双击 .node-title 进入就地改名，Enter 提交并支持撤销', async () => {
        const { a } = await setupRename();
        await hlp.dblclick(`li.node[data-node-id="${a}"] .node-title`);
        await hlp.waitFor('!!document.querySelector(".node-card .rename-input")', '出现节点改名框');
        const inputState = await page.evaluate<{ focused: boolean; value: string }>(
          `const inp = document.querySelector('.node-card .rename-input');` +
            `return { focused: document.activeElement === inp, value: inp.value };`,
        );
        assert.strictEqual(inputState.focused, true);
        assert.strictEqual(inputState.value, '初始标题');

        await sleep(550);
        await hlp.type('标题已提交');
        await hlp.key('Enter', 'Enter', 13);
        await hlp.waitFor('!document.querySelector(".node-card .rename-input")', '改名框关闭');

        const after = await page.evaluate<{ modelTitle: string; domTitle: string }>(
          `return {` +
            `  modelTitle: TL.store.findNode(${JSON.stringify(a)})?.title ?? '',` +
            `  domTitle: document.querySelector('li.node[data-node-id=' + ${JSON.stringify(a)} + '] .node-title')?.textContent ?? '',` +
            `};`,
        );
        assert.strictEqual(after.modelTitle, '标题已提交');
        assert.strictEqual(after.domTitle, '标题已提交');

        await page.evaluate('TL.store.undo(); return true;');
        await nextFrames(page);
        assert.strictEqual(
          await page.evaluate<string>(`return TL.store.findNode(${JSON.stringify(a)})?.title ?? '';`),
          '初始标题',
        );
      });

      await suite.check('双击卡片非交互空白处进入就地改名，Esc 取消保留原标题', async () => {
        const { a } = await setupRename();
        await dblclickCardBlank(page, a);
        await hlp.waitFor('!!document.querySelector(".node-card .rename-input")', '空白处双击进入改名');
        await hlp.type('不该保存的名字');
        await hlp.key('Escape', 'Escape', 27);
        await hlp.waitFor('!document.querySelector(".node-card .rename-input")', 'Esc 退出改名');

        const title = await page.evaluate<string>(
          `return TL.store.findNode(${JSON.stringify(a)})?.title ?? '';`,
        );
        assert.strictEqual(title, '初始标题');
      });

      await suite.check('就地改名未提交时切换选中节点，自动提交不丢字', async () => {
        const { a, b } = await setupRename();
        await hlp.dblclick(`li.node[data-node-id="${a}"] .node-title`);
        await hlp.waitFor('!!document.querySelector(".node-card .rename-input")', '进入改名');
        await hlp.type('切选中前输入');

        // 不按 Enter/blur，直接切选中到另一个节点触发 render -> commitActive()
        await page.evaluate(`TL.store.select(${JSON.stringify(b)}); return true;`);
        await nextFrames(page);

        const state = await page.evaluate<{ aTitle: string; selected: string | null; renaming: boolean }>(
          `return {` +
            `  aTitle: TL.store.findNode(${JSON.stringify(a)})?.title ?? '',` +
            `  selected: TL.store.selection.nodeId,` +
            `  renaming: !!document.querySelector('.node-card .rename-input'),` +
            `};`,
        );
        assert.strictEqual(state.aTitle, '切选中前输入');
        assert.strictEqual(state.selected, b);
        assert.strictEqual(state.renaming, false);
      });

      await suite.check('就地改名未提交时触发视图重绘，自动提交不丢字', async () => {
        const { a } = await setupRename();
        await hlp.dblclick(`li.node[data-node-id="${a}"] .node-title`);
        await hlp.waitFor('!!document.querySelector(".node-card .rename-input")', '进入改名');
        await hlp.type('重绘前提交的字');

        await page.evaluate('TL.store.setView("horizontal"); return true;');
        await nextFrames(page);
        const state = await page.evaluate<{ aTitle: string; domTitle: string; view: string }>(
          `return {` +
            `  aTitle: TL.store.findNode(${JSON.stringify(a)})?.title ?? '',` +
            `  domTitle: document.querySelector('li.node[data-node-id=' + ${JSON.stringify(a)} + '] .node-title')?.textContent ?? '',` +
            `  view: TL.store.viewState.view,` +
            `};`,
        );
        assert.strictEqual(state.view, 'horizontal');
        assert.strictEqual(state.aTitle, '重绘前提交的字');
        assert.strictEqual(state.domTitle, '重绘前提交的字');
        await page.evaluate('TL.store.setView("vertical"); return true;');
      });

      await suite.check('双击 .node-body 正文与 .chip-link 链接芯片绝不触发改名', async () => {
        const { a } = await setupRename();
        await hlp.dblclick(`li.node[data-node-id="${a}"] .node-body`);
        const afterBody = await page.evaluate<{ renaming: boolean; userSelect: string }>(
          `const body = document.querySelector('li.node[data-node-id=' + ${JSON.stringify(a)} + '] .node-body');` +
            `const cs = getComputedStyle(body);` +
            `return {` +
            `  renaming: !!document.querySelector('.rename-input'),` +
            `  userSelect: cs.userSelect || cs.webkitUserSelect || '',` +
            `};`,
        );
        assert.strictEqual(afterBody.renaming, false, '双击正文绝不进入改名');
        assert.notStrictEqual(afterBody.userSelect, 'none', '正文应允许双击选词');

        // 临时屏蔽 window.open 防止真实开新标签页
        await page.evaluate('window.__origOpen = window.open; window.open = () => null; return true;');
        await hlp.dblclick(`li.node[data-node-id="${a}"] .chip-link`);
        await page.evaluate('window.open = window.__origOpen; delete window.__origOpen; return true;');
        const renamingAfterChip = await page.evaluate<boolean>(
          'return !!document.querySelector(".rename-input");',
        );
        assert.strictEqual(renamingAfterChip, false, '双击链接芯片绝不进入改名');
      });
    });

    /* ================================================================ *
     * 3. multiselect: 多选、Ctrl+A/Esc、复制/剪切/Ctrl+D、右键同级粘贴
     * ================================================================ */
    await suite.section('multiselect', async () => {
      const setupMulti = async (): Promise<{
        ax: string;
        a: string;
        a1: string;
        a2: string;
        b: string;
        c: string;
      }> => {
        return page.evaluate<{ ax: string; a: string; a1: string; a2: string; b: string; c: string }>(
          `TL.store.reset();` +
            `const ax = TL.store.activePage().axes[0].id;` +
            `const a = TL.store.addNodeToAxis(ax); TL.store.setField(a, 'title', '甲');` +
            `const a1 = TL.store.addChild(a); TL.store.setField(a1, 'title', '甲-1');` +
            `const a2 = TL.store.addChild(a); TL.store.setField(a2, 'title', '甲-2');` +
            `const b = TL.store.addNodeToAxis(ax); TL.store.setField(b, 'title', '乙');` +
            `const c = TL.store.addNodeToAxis(ax); TL.store.setField(c, 'title', '丙');` +
            `TL.store.select(null);` +
            `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));` +
            `return { ax, a, a1, a2, b, c };`,
        );
      };

      await suite.check('单击单选、Ctrl+点击加选与反选、Shift+点击范围选择', async () => {
        const ids = await setupMulti();

        // 单击单选 a
        await clickCardWithModifiers(page, hlp, ids.a, 0);
        assert.deepStrictEqual(await page.evaluate<string[]>('return TL.store.selectedIds();'), [ids.a]);

        // Ctrl+点击加选 b（CDP modifiers: 2 = Ctrl）
        await clickCardWithModifiers(page, hlp, ids.b, 2);
        const afterAdd = await page.evaluate<{
          selected: string[];
          primary: string | null;
          panelTitle: string;
          domCount: number;
        }>(
          `return {` +
            `  selected: TL.store.selectedIds(),` +
            `  primary: TL.store.selection.nodeId,` +
            `  panelTitle: document.querySelector('.panel-title')?.textContent ?? '',` +
            `  domCount: document.querySelectorAll('.node-card.is-selected').length,` +
            `};`,
        );
        assert.deepStrictEqual(afterAdd.selected, [ids.a, ids.b]);
        assert.strictEqual(afterAdd.primary, ids.b);
        assert.strictEqual(afterAdd.panelTitle, '已选 2 个节点');
        assert.strictEqual(afterAdd.domCount, 2);

        // 再 Ctrl+点击 b 反选
        await clickCardWithModifiers(page, hlp, ids.b, 2);
        assert.deepStrictEqual(await page.evaluate<string[]>('return TL.store.selectedIds();'), [ids.a]);

        // Shift+点击范围选择：从 a1 到 b（CDP modifiers: 8 = Shift）
        await clickCardWithModifiers(page, hlp, ids.a1, 0);
        await clickCardWithModifiers(page, hlp, ids.b, 8);
        assert.deepStrictEqual(
          await page.evaluate<string[]>('return TL.store.selectedIds();'),
          [ids.a1, ids.a2, ids.b],
        );
      });

      await suite.check('Ctrl+A 全选当前页全部节点，Esc 清空选中', async () => {
        const ids = await setupMulti();
        await page.evaluate('document.activeElement?.blur?.(); return true;');
        await hlp.press('a', { ctrlKey: true });
        await nextFrames(page);
        assert.deepStrictEqual(
          await page.evaluate<string[]>('return TL.store.selectedIds();'),
          [ids.a, ids.a1, ids.a2, ids.b, ids.c],
        );

        await hlp.press('Escape');
        await nextFrames(page);
        const cleared = await page.evaluate<{ ids: string[]; domCount: number }>(
          `return {` +
            `  ids: TL.store.selectedIds(),` +
            `  domCount: document.querySelectorAll('.node-card.is-selected').length,` +
            `};`,
        );
        assert.deepStrictEqual(cleared.ids, []);
        assert.strictEqual(cleared.domCount, 0);
      });

      await suite.check('Ctrl+C 复制与 Ctrl+X 剪切后可撤销恢复', async () => {
        const ids = await setupMulti();
        await page.evaluate(`TL.store.select(${JSON.stringify(ids.a)}); return true;`);
        await hlp.press('c', { ctrlKey: true });
        const afterCopy = await page.evaluate<{ clipRoots: string[] | null; toast: string }>(
          `return {` +
            `  clipRoots: TL.store.clipboard ? TL.store.clipboard.roots.slice() : null,` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `};`,
        );
        assert.deepStrictEqual(afterCopy.clipRoots, [ids.a]);
        assert.match(afterCopy.toast, /已复制 1 个节点/);

        await page.evaluate(`TL.store.select(${JSON.stringify(ids.c)}); return true;`);
        await hlp.press('x', { ctrlKey: true });
        await nextFrames(page);
        const afterCut = await page.evaluate<{
          cExists: boolean;
          clipRoots: string[] | null;
          toast: string;
        }>(
          `return {` +
            `  cExists: !!TL.store.findNode(${JSON.stringify(ids.c)}),` +
            `  clipRoots: TL.store.clipboard ? TL.store.clipboard.roots.slice() : null,` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `};`,
        );
        assert.strictEqual(afterCut.cExists, false);
        assert.deepStrictEqual(afterCut.clipRoots, [ids.c]);
        assert.match(afterCut.toast, /已剪切 1 个节点/);

        await hlp.press('z', { ctrlKey: true });
        await nextFrames(page);
        assert.strictEqual(
          await page.evaluate<boolean>(`return !!TL.store.findNode(${JSON.stringify(ids.c)});`),
          true,
        );
      });

      await suite.check('Ctrl+D 原地复制不污染剪贴板，且多选无 n^2 膨胀', async () => {
        const ids = await setupMulti();
        // 先把 a 放入剪贴板作为哨兵
        await page.evaluate(`TL.store.select(${JSON.stringify(ids.a)}); return true;`);
        await hlp.press('c', { ctrlKey: true });

        // 多选 b 与 c（2 个节点），按 Ctrl+D 原地复制
        await page.evaluate(
          `TL.store.select(${JSON.stringify(ids.b)});` +
            `TL.store.select(${JSON.stringify(ids.c)}, null, { additive: true });` +
            `return true;`,
        );
        const beforeCount = await page.evaluate<number>('return TL.store.nodeCount();');
        await hlp.press('d', { ctrlKey: true });
        await nextFrames(page);

        const afterDup = await page.evaluate<{
          nodeCount: number;
          clipRoots: string[] | null;
          axisTitles: string[];
          selectedCount: number;
          toast: string;
        }>(
          `return {` +
            `  nodeCount: TL.store.nodeCount(),` +
            `  clipRoots: TL.store.clipboard ? TL.store.clipboard.roots.slice() : null,` +
            `  axisTitles: TL.store.activePage().axes[0].nodes.map((id) => TL.store.findNode(id)?.title ?? ''),` +
            `  selectedCount: TL.store.selectedIds().length,` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `};`,
        );
        assert.strictEqual(afterDup.nodeCount, beforeCount + 2, '多选 2 个节点原地复制应严格只增加 2 个节点');
        assert.strictEqual(afterDup.selectedCount, 2);
        assert.deepStrictEqual(afterDup.clipRoots, [ids.a], 'Ctrl+D 不得污染剪贴板');
        assert.deepStrictEqual(afterDup.axisTitles, ['甲', '乙', '乙', '丙', '丙']);
        assert.match(afterDup.toast, /已原地复制 2 个节点/);
      });

      await suite.check('右键节点菜单「在后面粘贴」插到同级后面', async () => {
        const ids = await setupMulti();
        await page.evaluate(`TL.store.select(${JSON.stringify(ids.a)}); return true;`);
        await hlp.press('c', { ctrlKey: true });

        await hlp.rightClick(`li.node[data-node-id="${ids.b}"] > .node-card`);
        await clickMenuItem(page, hlp, '在后面粘贴');

        const afterPaste = await page.evaluate<{
          axisNodes: string[];
          bIndex: number;
          pastedTitle: string;
          pastedKids: number;
          bKids: number;
        }>(
          `const axisNodes = TL.store.activePage().axes[0].nodes.slice();` +
            `const bIdx = axisNodes.indexOf(${JSON.stringify(ids.b)});` +
            `const pastedId = axisNodes[bIdx + 1];` +
            `const pasted = pastedId ? TL.store.findNode(pastedId) : null;` +
            `return {` +
            `  axisNodes,` +
            `  bIndex: bIdx,` +
            `  pastedTitle: pasted?.title ?? '',` +
            `  pastedKids: pasted?.children.length ?? 0,` +
            `  bKids: TL.store.findNode(${JSON.stringify(ids.b)})?.children.length ?? 0,` +
            `};`,
        );
        assert.strictEqual(afterPaste.bKids, 0, '右键「在后面粘贴」应插到同级后面而非子节点');
        assert.strictEqual(afterPaste.axisNodes.length, 4);
        assert.strictEqual(afterPaste.bIndex, 1);
        assert.strictEqual(afterPaste.pastedTitle, '甲');
        assert.strictEqual(afterPaste.pastedKids, 2, '应把整棵子树复制过来');
      });
    });

    /* ================================================================ *
     * 4. paste: 五级文本粘贴分流 + 未归类粘贴提醒
     * ================================================================ */
    await suite.section('paste', async () => {
      const setupPaste = async (): Promise<{ ax: string; a: string; b: string }> => {
        return page.evaluate<{ ax: string; a: string; b: string }>(
          `TL.store.reset();` +
            `const ax = TL.store.activePage().axes[0].id;` +
            `const a = TL.store.addNodeToAxis(ax);` +
            `TL.store.setField(a, 'title', '宿主甲');` +
            `TL.store.setField(a, 'body', '原有正文');` +
            `const b = TL.store.addNodeToAxis(ax);` +
            `TL.store.setField(b, 'title', '节点乙');` +
            `TL.store.select(null);` +
            `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));` +
            `return { ax, a, b };`,
        );
      };

      await suite.check('Ctrl+V 不在 keydown 被拦截，允许原生 paste 事件触发', async () => {
        await setupPaste();
        const prevented = await page.evaluate<boolean>(
          `const ev = new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true });` +
            `document.body.dispatchEvent(ev);` +
            `return ev.defaultPrevented;`,
        );
        assert.strictEqual(prevented, false);
      });

      await suite.check('粘贴节点标记 timeline-edit:node: 粘为选中节点的子节点', async () => {
        const ids = await setupPaste();
        await page.evaluate(`TL.store.select(${JSON.stringify(ids.a)}); return true;`);
        await hlp.press('c', { ctrlKey: true });

        await page.evaluate(`TL.store.select(${JSON.stringify(ids.b)}); return true;`);
        const prevented = await dispatchPasteText(page, `timeline-edit:node:${ids.a}`);
        assert.strictEqual(prevented, true);

        const r = await page.evaluate<{ kids: string[]; kidTitle: string; toast: string }>(
          `const nodeB = TL.store.findNode(${JSON.stringify(ids.b)});` +
            `const firstKid = nodeB.children[0] ? TL.store.findNode(nodeB.children[0]) : null;` +
            `return {` +
            `  kids: nodeB.children.slice(),` +
            `  kidTitle: firstKid?.title ?? '',` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `};`,
        );
        assert.strictEqual(r.kids.length, 1);
        assert.notStrictEqual(r.kids[0], ids.a);
        assert.strictEqual(r.kidTitle, '宿主甲');
        assert.match(r.toast, /子节点/);
      });

      await suite.check('粘贴完整网址与裸域名自动添加 web 链接（裸域名补 https://）', async () => {
        const ids = await setupPaste();
        await page.evaluate(`TL.store.select(${JSON.stringify(ids.b)}); return true;`);

        await dispatchPasteText(page, 'https://example.com/notes');
        await dispatchPasteText(page, 'docs.example.org/guide');

        const r = await page.evaluate<{ links: LinkSnapshot[]; toast: string }>(
          `const nodeB = TL.store.findNode(${JSON.stringify(ids.b)});` +
            `return {` +
            `  links: nodeB.links.map((l) => ({ type: l.type, target: l.target, label: l.label })),` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `};`,
        );
        assert.strictEqual(r.links.length, 2);
        assert.deepStrictEqual(r.links[0], {
          type: 'web',
          target: 'https://example.com/notes',
          label: '',
        });
        assert.deepStrictEqual(r.links[1], {
          type: 'web',
          target: 'https://docs.example.org/guide',
          label: '',
        });
        assert.match(r.toast, /网页链接/);
      });

      await suite.check('粘贴本地路径自动添加 file 链接', async () => {
        const ids = await setupPaste();
        await page.evaluate(`TL.store.select(${JSON.stringify(ids.b)}); return true;`);
        await dispatchPasteText(page, 'D:\\资料\\分镜说明.pdf');

        const r = await page.evaluate<{ link: LinkSnapshot | null; toast: string }>(
          `const nodeB = TL.store.findNode(${JSON.stringify(ids.b)});` +
            `const l = nodeB.links[0] ?? null;` +
            `return {` +
            `  link: l ? { type: l.type, target: l.target, label: l.label } : null,` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `};`,
        );
        assert.deepStrictEqual(r.link, {
          type: 'file',
          target: 'D:\\资料\\分镜说明.pdf',
          label: '',
        });
        assert.match(r.toast, /本地文件链接/);
      });

      await suite.check('粘贴缩进大纲一步建树，且一步 Ctrl+Z 撤销整棵大纲树', async () => {
        const ids = await setupPaste();
        await page.evaluate(`TL.store.select(${JSON.stringify(ids.a)}); return true;`);
        const beforeCount = await page.evaluate<number>('return TL.store.nodeCount();');

        await dispatchPasteText(page, '- 第一幕\n  - 开场\n  - 冲突\n- 第二幕');

        const afterOutline = await page.evaluate<{
          kidTitles: string[];
          grandTitles: string[];
          nodeCount: number;
          toast: string;
        }>(
          `const host = TL.store.findNode(${JSON.stringify(ids.a)});` +
            `const kids = host.children.map((id) => TL.store.findNode(id));` +
            `return {` +
            `  kidTitles: kids.map((k) => k?.title ?? ''),` +
            `  grandTitles: kids[0] ? kids[0].children.map((id) => TL.store.findNode(id)?.title ?? '') : [],` +
            `  nodeCount: TL.store.nodeCount(),` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `};`,
        );
        assert.deepStrictEqual(afterOutline.kidTitles, ['第一幕', '第二幕']);
        assert.deepStrictEqual(afterOutline.grandTitles, ['开场', '冲突']);
        assert.strictEqual(afterOutline.nodeCount, beforeCount + 4);
        assert.match(afterOutline.toast, /按大纲新建 4 个节点/);

        await page.evaluate('document.activeElement?.blur?.(); return true;');
        await hlp.press('z', { ctrlKey: true });
        await nextFrames(page);
        const afterUndo = await page.evaluate<{ nodeCount: number; hostKids: number; toast: string }>(
          `return {` +
            `  nodeCount: TL.store.nodeCount(),` +
            `  hostKids: TL.store.findNode(${JSON.stringify(ids.a)})?.children.length ?? -1,` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `};`,
        );
        assert.strictEqual(afterUndo.nodeCount, beforeCount, '一步 Ctrl+Z 应撤销整棵大纲树');
        assert.strictEqual(afterUndo.hostKids, 0);
        assert.match(afterUndo.toast, /已撤销「粘贴大纲」/);
      });

      await suite.check('粘贴普通文字换行追加到原正文末尾；空白画布粘贴落入 unfiled 并给出提醒', async () => {
        const ids = await setupPaste();
        await page.evaluate(`TL.store.select(${JSON.stringify(ids.a)}); return true;`);
        await dispatchPasteText(page, '追加第一行\n追加第二行');
        const body = await page.evaluate<string>(
          `return TL.store.findNode(${JSON.stringify(ids.a)})?.body ?? '';`,
        );
        assert.strictEqual(body, '原有正文\n追加第一行\n追加第二行');

        // 未选中节点在空白画布粘贴 -> 当前页 unfiled 未归类区
        await page.evaluate('TL.store.select(null); return true;');
        await nextFrames(page);
        await dispatchPasteText(page, '空白画布粘入内容');

        const unfiled = await page.evaluate<{
          count: number;
          body: string;
          sectionVisible: boolean;
          sectionTitle: string;
          toast: string;
          isWarn: boolean;
        }>(
          `const page = TL.store.activePage();` +
            `const uid = page.unfiled[0];` +
            `const toast = document.getElementById('toast');` +
            `return {` +
            `  count: page.unfiled.length,` +
            `  body: uid ? TL.store.findNode(uid)?.body ?? '' : '',` +
            `  sectionVisible: !!document.querySelector('.axis-unfiled'),` +
            `  sectionTitle: document.querySelector('.axis-unfiled .unfiled-title')?.textContent ?? '',` +
            `  toast: toast?.textContent ?? '',` +
            `  isWarn: toast?.classList.contains('toast-warn') ?? false,` +
            `};`,
        );
        assert.strictEqual(unfiled.count, 1);
        assert.strictEqual(unfiled.body, '空白画布粘入内容');
        assert.strictEqual(unfiled.sectionVisible, true);
        assert.strictEqual(unfiled.sectionTitle, '未归类');
        assert.match(unfiled.toast, /未归类/);
        assert.strictEqual(unfiled.isWarn, true);
      });
    });

    /* ================================================================ *
     * 5. delete: 分级删除保护与可点击撤销 Toast
     * ================================================================ */
    await suite.section('delete', async () => {
      const setupDelete = async (): Promise<{
        singleId: string;
        fiveRootId: string;
        sixRootId: string;
      }> => {
        return page.evaluate<{ singleId: string; fiveRootId: string; sixRootId: string }>(
          `TL.store.reset();` +
            `const ax = TL.store.activePage().axes[0].id;` +
            `const singleId = TL.store.addNodeToAxis(ax); TL.store.setField(singleId, 'title', '单节点');` +
            `const fiveRootId = TL.store.addNodeToAxis(ax); TL.store.setField(fiveRootId, 'title', '五节点根');` +
            `let cur5 = fiveRootId;` +
            `for (let i = 0; i < 4; i++) cur5 = TL.store.addChild(cur5);` +
            `const sixRootId = TL.store.addNodeToAxis(ax); TL.store.setField(sixRootId, 'title', '六节点根');` +
            `let cur6 = sixRootId;` +
            `for (let i = 0; i < 5; i++) cur6 = TL.store.addChild(cur6);` +
            `TL.store.select(null);` +
            `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));` +
            `return { singleId, fiveRootId, sixRootId };`,
        );
      };

      await suite.check('删除 <= 5 个节点（1 个与 5 个）不弹确认框，直接删除并弹出可点击「撤销」Toast', async () => {
        const ids = await setupDelete();
        const total = await page.evaluate<number>('return TL.store.nodeCount();');
        assert.strictEqual(total, 12);

        // 删除 1 个节点
        await page.evaluate(`TL.store.select(${JSON.stringify(ids.singleId)}); document.activeElement?.blur?.(); return true;`);
        await hlp.press('Delete');
        await nextFrames(page);
        const del1 = await page.evaluate<{
          hasDialog: boolean;
          count: number;
          toastText: string;
          hasAction: boolean;
          pointerEvents: string;
        }>(
          `const toast = document.getElementById('toast');` +
            `return {` +
            `  hasDialog: !!document.querySelector('.overlay'),` +
            `  count: TL.store.nodeCount(),` +
            `  toastText: toast?.textContent ?? '',` +
            `  hasAction: !!toast?.querySelector('.toast-action'),` +
            `  pointerEvents: getComputedStyle(toast).pointerEvents,` +
            `};`,
        );
        assert.strictEqual(del1.hasDialog, false, '删 1 个节点不应弹确认框');
        assert.strictEqual(del1.count, 11);
        assert.match(del1.toastText, /已删除 1 个节点/);
        assert.strictEqual(del1.hasAction, true);
        assert.strictEqual(del1.pointerEvents, 'auto');

        // 再删 5 个节点（边界值 <= 5）
        await page.evaluate(`TL.store.select(${JSON.stringify(ids.fiveRootId)}); document.activeElement?.blur?.(); return true;`);
        await hlp.press('Delete');
        await nextFrames(page);
        const del5 = await page.evaluate<{ hasDialog: boolean; count: number; toastText: string }>(
          `return {` +
            `  hasDialog: !!document.querySelector('.overlay'),` +
            `  count: TL.store.nodeCount(),` +
            `  toastText: document.getElementById('toast')?.textContent ?? '',` +
            `};`,
        );
        assert.strictEqual(del5.hasDialog, false, '删 5 个节点（临界值）不应弹确认框');
        assert.strictEqual(del5.count, 6);
        assert.match(del5.toastText, /已删除 5 个节点/);
      });

      await suite.check('点击 Toast 上的「撤销」按钮立即恢复被删节点', async () => {
        const before = await page.evaluate<number>('return TL.store.nodeCount();');
        assert.strictEqual(before, 6);
        await hlp.click('#toast .toast-action');
        await nextFrames(page);
        const after = await page.evaluate<{ count: number; toastText: string }>(
          `return {` +
            `  count: TL.store.nodeCount(),` +
            `  toastText: document.getElementById('toast')?.textContent ?? '',` +
            `};`,
        );
        assert.strictEqual(after.count, 11, '点击 Toast 撤销应恢复 5 个节点');
        assert.match(after.toastText, /已撤销「删除节点」/);
      });

      await suite.check('删除 > 5 个节点（含子树共 6 个）先弹危险确认弹窗，点取消不删除', async () => {
        const ids = await setupDelete();
        const before = await page.evaluate<number>('return TL.store.nodeCount();');
        await page.evaluate(`TL.store.select(${JSON.stringify(ids.sixRootId)}); document.activeElement?.blur?.(); return true;`);
        await hlp.press('Delete');
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '危险确认弹窗出现');

        const dialogInfo = await page.evaluate<{
          title: string;
          text: string;
          hasDangerBtn: boolean;
        }>(
          `const dlg = document.querySelector('.overlay .dialog');` +
            `return {` +
            `  title: dlg.querySelector('.dialog-title')?.textContent ?? '',` +
            `  text: dlg.querySelector('.dialog-text')?.textContent ?? '',` +
            `  hasDangerBtn: !!dlg.querySelector('.dialog-actions .btn-danger'),` +
            `};`,
        );
        assert.match(dialogInfo.title, /删除 6 个节点/);
        assert.match(dialogInfo.text, /6 个节点/);
        assert.strictEqual(dialogInfo.hasDangerBtn, true);

        await page.evaluate(
          `const btns = Array.from(document.querySelectorAll('.overlay .dialog-actions .btn'));` +
            `const cancel = btns.find((b) => /取消/.test(b.textContent ?? ''));` +
            `cancel.click(); return true;`,
        );
        await hlp.waitFor('!document.querySelector(".overlay")', '确认弹窗关闭');
        assert.strictEqual(await page.evaluate<number>('return TL.store.nodeCount();'), before);
      });

      await suite.check('危险确认弹窗点「删除」后删掉 6 个节点，并弹出带「撤销」按钮的 Toast 可一键恢复', async () => {
        const before = await page.evaluate<number>('return TL.store.nodeCount();');
        await hlp.press('Delete');
        await hlp.waitFor('!!document.querySelector(".overlay .dialog-actions .btn-danger")', '确认弹窗出现');
        await hlp.click('.overlay .dialog-actions .btn-danger');
        await hlp.waitFor('!document.querySelector(".overlay")', '确认弹窗关闭');

        const afterConfirm = await page.evaluate<{
          count: number;
          toastText: string;
          hasAction: boolean;
        }>(
          `const toast = document.getElementById('toast');` +
            `return {` +
            `  count: TL.store.nodeCount(),` +
            `  toastText: toast?.textContent ?? '',` +
            `  hasAction: !!toast?.querySelector('.toast-action'),` +
            `};`,
        );
        assert.strictEqual(afterConfirm.count, before - 6);
        assert.match(afterConfirm.toastText, /已删除 6 个节点/);
        assert.strictEqual(afterConfirm.hasAction, true);

        await hlp.click('#toast .toast-action');
        await nextFrames(page);
        assert.strictEqual(await page.evaluate<number>('return TL.store.nodeCount();'), before);
      });
    });

    /* ================================================================ *
     * 6. tabs-menus: 页面标签管理与四类右键菜单
     * ================================================================ */
    await suite.section('tabs-menus', async () => {
      // 使用全新标签页，保证 store.clipboard 与 linkClipboard 均为空，可靠校验禁用态
      const tabsPage = await browser.newPage(DIST_INDEX_URL);
      pages.push(tabsPage);
      const tb = attachBrowser(browser, tabsPage);
      await waitForAppReady(tb);

      await suite.check('页面标签新建：中文数字补缺命名与自定义改名不占自动编号', async () => {
        await tabsPage.evaluate('TL.store.reset(); return true;');
        await nextFrames(tabsPage);

        await tb.click('.tab-add');
        await tb.waitFor('document.querySelectorAll("#page-tabs .tab").length === 2', '新建页面二');
        await tb.click('.tab-add');
        await tb.waitFor('document.querySelectorAll("#page-tabs .tab").length === 3', '新建页面三');

        const initialTitles = await tabsPage.evaluate<string[]>(
          'return TL.store.project.pages.map((p) => p.title);',
        );
        assert.deepStrictEqual(initialTitles, ['页面一', '页面二', '页面三']);

        // 删掉中间的「页面二」，再点「＋」应补缺为「页面二」
        await tabsPage.evaluate('TL.store.deletePage(TL.store.project.pages[1].id); return true;');
        await nextFrames(tabsPage);
        await tb.click('.tab-add');
        await tb.waitFor('document.querySelectorAll("#page-tabs .tab").length === 3', '补缺新建页面');
        const filledTitles = await tabsPage.evaluate<string[]>(
          'return TL.store.project.pages.map((p) => p.title);',
        );
        assert.deepStrictEqual(filledTitles, ['页面一', '页面三', '页面二']);

        // 把「页面二」改自定义名后，再新建仍能拿回「页面二」编号
        await tabsPage.evaluate(
          'TL.store.setPageTitle(TL.store.project.pages[2].id, "自定义分页"); return true;',
        );
        await nextFrames(tabsPage);
        await tb.click('.tab-add');
        await tb.waitFor('document.querySelectorAll("#page-tabs .tab").length === 4', '自定义后新建页面');
        const afterCustom = await tabsPage.evaluate<string[]>(
          'return TL.store.project.pages.map((p) => p.title);',
        );
        assert.deepStrictEqual(afterCustom, ['页面一', '页面三', '自定义分页', '页面二']);
      });

      await suite.check('双击页面标签进入改名，Enter 提交、Esc 取消、右键重命名', async () => {
        await tabsPage.evaluate('TL.store.reset(); return true;');
        await nextFrames(tabsPage);

        await tb.dblclick('#page-tabs .tab:nth-child(1) .tab-label');
        await tb.waitFor('!!document.querySelector(".tab-rename")', '标签改名输入框');
        await tb.type('我的主页');
        await tb.key('Enter', 'Enter', 13);
        await tb.waitFor('!document.querySelector(".tab-rename")', '标签改名完成');
        assert.strictEqual(
          await tabsPage.evaluate<string>('return TL.store.project.pages[0].title;'),
          '我的主页',
        );

        await sleep(550);
        await tb.dblclick('#page-tabs .tab:nth-child(1) .tab-label');
        await tb.waitFor('!!document.querySelector(".tab-rename")', '再次进入改名');
        await tb.type('取消的名字');
        await tb.key('Escape', 'Escape', 27);
        await tb.waitFor('!document.querySelector(".tab-rename")', 'Esc 取消标签改名');
        assert.strictEqual(
          await tabsPage.evaluate<string>('return TL.store.project.pages[0].title;'),
          '我的主页',
        );

        await tb.rightClick('#page-tabs .tab:nth-child(1)');
        const tabMenuItems = await readMenuItems(tabsPage);
        assert.deepStrictEqual(
          tabMenuItems.map((i) => ({ label: i.label, disabled: i.disabled })),
          [
            { label: '重命名页面', disabled: false },
            { label: '新增页面', disabled: false },
            { label: '删除页面', disabled: true },
          ],
        );

        await sleep(550);
        await clickMenuItem(tabsPage, tb, '重命名页面');
        await tb.waitFor('!!document.querySelector(".tab-rename")', '右键打开标签改名框');
        await tb.type('右键重命名页');
        await tb.key('Enter', 'Enter', 13);
        await tb.waitFor('!document.querySelector(".tab-rename")', '右键改名提交');
        assert.strictEqual(
          await tabsPage.evaluate<string>('return TL.store.project.pages[0].title;'),
          '右键重命名页',
        );
      });

      await suite.check('删除页面弹危险确认弹窗，取消不删、确认删除并给撤销 Toast；仅剩一页时禁用删除', async () => {
        await tabsPage.evaluate('TL.store.reset(); TL.store.addPage("待删页"); return true;');
        await nextFrames(tabsPage);

        await tb.click('#page-tabs .tab.is-active .tab-close');
        await tb.waitFor('!!document.querySelector(".overlay .dialog")', '删除页面确认弹窗');
        await tabsPage.evaluate(
          'Array.from(document.querySelectorAll(".overlay .dialog-actions .btn")).find((b) => /取消/.test(b.textContent)).click(); return true;',
        );
        await tb.waitFor('!document.querySelector(".overlay")', '取消关闭确认弹窗');
        assert.strictEqual(await tabsPage.evaluate<number>('return TL.store.project.pages.length;'), 2);

        await tb.rightClick('#page-tabs .tab.is-active');
        await clickMenuItem(tabsPage, tb, '删除页面');
        await tb.waitFor('!!document.querySelector(".overlay .dialog-actions .btn-danger")', '确认删除弹窗');
        await tb.click('.overlay .dialog-actions .btn-danger');
        await tb.waitFor('!document.querySelector(".overlay")', '确认删除弹窗关闭');

        const afterDel = await tabsPage.evaluate<{
          pages: number;
          toast: string;
          hasUndo: boolean;
        }>(
          `const toast = document.getElementById('toast');` +
            `return {` +
            `  pages: TL.store.project.pages.length,` +
            `  toast: toast?.textContent ?? '',` +
            `  hasUndo: !!toast?.querySelector('.toast-action'),` +
            `};`,
        );
        assert.strictEqual(afterDel.pages, 1);
        assert.match(afterDel.toast, /已删除页面「待删页」/);
        assert.strictEqual(afterDel.hasUndo, true);
      });

      await suite.check('节点右键菜单：禁用态（无链接剪贴板/无子节点/空剪贴板）与新增/折叠操作', async () => {
        const nodeId = await tabsPage.evaluate<string>(
          `TL.store.reset();` +
            `const ax = TL.store.activePage().axes[0].id;` +
            `const id = TL.store.addNodeToAxis(ax);` +
            `TL.store.setField(id, 'title', '菜单测试节点');` +
            `TL.store.select(null);` +
            `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));` +
            `return id;`,
        );

        await tb.rightClick(`li.node[data-node-id="${nodeId}"] > .node-card`);
        await tb.waitFor('!!document.querySelector(".menu")', '节点右键菜单');
        const items = await readMenuItems(tabsPage);
        const byLabel = new Map(items.map((i) => [i.label, i]));

        assert.strictEqual(byLabel.get('粘贴节点链接')?.disabled, true, '未复制节点链接时应禁用「粘贴节点链接」');
        assert.strictEqual(byLabel.get('折叠')?.disabled, true, '无子节点时应禁用「折叠」');
        assert.strictEqual(byLabel.get('在后面粘贴')?.disabled, true, '空剪贴板时应禁用「在后面粘贴」');
        assert.strictEqual(byLabel.get('删除')?.danger, true);

        await clickMenuItem(tabsPage, tb, '新增子节点');
        assert.strictEqual(
          await tabsPage.evaluate<number>(
            `return TL.store.findNode(${JSON.stringify(nodeId)})?.children.length ?? 0;`,
          ),
          1,
        );

        // 现在有子节点了，「折叠」应可用且更新 store.isCollapsed
        await tb.rightClick(`li.node[data-node-id="${nodeId}"] > .node-card`);
        await clickMenuItem(tabsPage, tb, '折叠');
        assert.strictEqual(
          await tabsPage.evaluate<boolean>(`return TL.store.isCollapsed(${JSON.stringify(nodeId)});`),
          true,
        );
      });

      await suite.check('节点右键菜单「复制节点链接」→ 另一节点「粘贴节点链接」，贴给自身被拒绝', async () => {
        const ids = await tabsPage.evaluate<{ a: string; b: string }>(
          `TL.store.reset();` +
            `const ax = TL.store.activePage().axes[0].id;` +
            `const a = TL.store.addNodeToAxis(ax); TL.store.setField(a, 'title', '源节点甲');` +
            `const b = TL.store.addNodeToAxis(ax); TL.store.setField(b, 'title', '目标节点乙');` +
            `TL.store.select(null);` +
            `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));` +
            `return { a, b };`,
        );

        await tb.rightClick(`li.node[data-node-id="${ids.a}"] > .node-card`);
        await clickMenuItem(tabsPage, tb, '复制节点链接');
        assert.match(
          await tabsPage.evaluate<string>('return document.getElementById("toast")?.textContent ?? "";'),
          /已复制节点链接/,
        );

        // 贴给自身：应弹出警告提示且不加链接
        await tb.rightClick(`li.node[data-node-id="${ids.a}"] > .node-card`);
        await clickMenuItem(tabsPage, tb, '粘贴节点链接');
        const selfRes = await tabsPage.evaluate<{ linksCount: number; toast: string; isWarn: boolean }>(
          `const toast = document.getElementById('toast');` +
            `return {` +
            `  linksCount: TL.store.findNode(${JSON.stringify(ids.a)})?.links.length ?? -1,` +
            `  toast: toast?.textContent ?? '',` +
            `  isWarn: toast?.classList.contains('toast-warn') ?? false,` +
            `};`,
        );
        assert.strictEqual(selfRes.linksCount, 0);
        assert.match(selfRes.toast, /不能链接到节点自己/);
        assert.strictEqual(selfRes.isWarn, true);

        // 贴给另一节点 b：应成功添加 node 链接
        await tb.rightClick(`li.node[data-node-id="${ids.b}"] > .node-card`);
        await clickMenuItem(tabsPage, tb, '粘贴节点链接');
        const targetRes = await tabsPage.evaluate<{ links: LinkSnapshot[]; toast: string }>(
          `const b = TL.store.findNode(${JSON.stringify(ids.b)});` +
            `return {` +
            `  links: b.links.map((l) => ({ type: l.type, target: l.target, label: l.label })),` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `};`,
        );
        assert.deepStrictEqual(targetRes.links, [{ type: 'node', target: ids.a, label: '源节点甲' }]);
        assert.match(targetRes.toast, /已添加指向「源节点甲」的链接/);
      });

      await suite.check('时间轴标题右键菜单：仅剩一轴时禁用删除，重命名与末尾新增节点正常工作', async () => {
        const axId = await tabsPage.evaluate<string>(
          `TL.store.reset();` +
            `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));` +
            `return TL.store.activePage().axes[0].id;`,
        );

        await tb.rightClick('section.axis .axis-head');
        await tb.waitFor('!!document.querySelector(".menu")', '时间轴右键菜单');
        const items = await readMenuItems(tabsPage);
        const byLabel = new Map(items.map((i) => [i.label, i]));

        assert.strictEqual(byLabel.get('在末尾粘贴')?.disabled, true, '空剪贴板时应禁用「在末尾粘贴」');
        assert.strictEqual(byLabel.get('删除时间轴')?.disabled, true, '仅剩一条时间轴时应禁用「删除时间轴」');

        await clickMenuItem(tabsPage, tb, '重命名');
        await tb.waitFor('!!document.querySelector(".axis-head .rename-input")', '时间轴改名输入框');
        await tb.type('主线剧情');
        await tb.key('Enter', 'Enter', 13);
        await tb.waitFor('!document.querySelector(".axis-head .rename-input")', '时间轴改名提交');
        assert.strictEqual(
          await tabsPage.evaluate<string>(`return TL.store.findAxis(${JSON.stringify(axId)})?.axis.title ?? '';`),
          '主线剧情',
        );

        await tb.rightClick('section.axis .axis-head');
        await clickMenuItem(tabsPage, tb, '在末尾新增节点');
        assert.strictEqual(
          await tabsPage.evaluate<number>(
            `return TL.store.findAxis(${JSON.stringify(axId)})?.axis.nodes.length ?? 0;`,
          ),
          1,
        );
      });

      await suite.check('画布空白右键菜单：新建时间轴、全部选中与剪贴板空/非空时的粘贴禁用态', async () => {
        const nodeId = await tabsPage.evaluate<string>(
          `TL.store.reset();` +
            `const ax = TL.store.activePage().axes[0].id;` +
            `const id = TL.store.addNodeToAxis(ax); TL.store.setField(id, 'title', '画布节点');` +
            `TL.store.select(null);` +
            `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));` +
            `return id;`,
        );

        // 剪贴板为空时打开空白右键菜单
        await tb.rightClick('#canvas', 0.9, 0.9);
        await tb.waitFor('!!document.querySelector(".menu")', '画布空白右键菜单');
        const emptyClipMenu = await readMenuItems(tabsPage);
        const byLabel1 = new Map(emptyClipMenu.map((i) => [i.label, i]));
        assert.strictEqual(byLabel1.get('在主时间轴末尾粘贴')?.disabled, true);

        await clickMenuItem(tabsPage, tb, '新增时间轴');
        assert.strictEqual(await tabsPage.evaluate<number>('return TL.store.activePage().axes.length;'), 2);

        // 复制一个节点后，「在主时间轴末尾粘贴」应变为可用，且「全部选中」可用
        await tabsPage.evaluate(`TL.store.copyNodes([${JSON.stringify(nodeId)}]); return true;`);
        await tb.rightClick('#canvas', 0.9, 0.9);
        await tb.waitFor('!!document.querySelector(".menu")', '有剪贴板时的空白右键菜单');
        const withClipMenu = await readMenuItems(tabsPage);
        const byLabel2 = new Map(withClipMenu.map((i) => [i.label, i]));
        assert.strictEqual(byLabel2.get('在主时间轴末尾粘贴')?.disabled, false);

        await clickMenuItem(tabsPage, tb, '在主时间轴末尾粘贴');
        assert.strictEqual(
          await tabsPage.evaluate<number>('return TL.store.activePage().axes[0].nodes.length;'),
          2,
        );

        await tb.rightClick('#canvas', 0.9, 0.9);
        await clickMenuItem(tabsPage, tb, '全部选中');
        assert.strictEqual(
          await tabsPage.evaluate<number>('return TL.store.selectedIds().length;'),
          2,
        );
      });
    });

    await suite.check('全程无未捕获异常与 console.error', () => {
      for (const p of pages) {
        assert.deepStrictEqual(p.errors, []);
      }
    });

    suite.finish();
  } finally {
    await browser.close();
  }
}

await main();
