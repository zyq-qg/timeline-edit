/* 阶段 3 E2E 测试：右侧面板四态切换与编辑、单卡局部重绘、焦点保护、折叠祖先正在输入浮标、2000 节点局部重绘性能基准。
 *   node tests/e2e/e2e-panel-focus.ts
 *   node tests/e2e/e2e-panel-focus.ts --section=panel,repaint,focus,hint,perf */

import assert from 'node:assert/strict';
import { launch } from '../harness/cdp.ts';
import {
  DIST_INDEX_URL,
  attachBrowser,
  createSuite,
  sleep,
} from '../harness/helpers.ts';

const suite = createSuite('e2e-panel-focus');

const browser = await launch({});
try {
  const page = await browser.newPage(DIST_INDEX_URL);
  const helper = attachBrowser(browser, page);

  const resetProject = async (): Promise<{ ax1: string; ax2: string; n1: string; n2: string; c1: string }> =>
    page.evaluate(`
      const s = TL.store;
      s.reset();
      const p = s.activePage();
      const ax1 = p.axes[0].id;
      const n1 = s.addNodeToAxis(ax1);
      s.setField(n1, 'title', '节点甲');
      s.setField(n1, 'time', '2026-03-01 09:00');
      s.setField(n1, 'body', '甲的正文内容');
      const c1 = s.addChild(n1);
      s.setField(c1, 'title', '子节点一');
      s.setField(c1, 'body', '子节点正文');
      const n2 = s.addNodeToAxis(ax1);
      s.setField(n2, 'title', '节点乙');
      const ax2 = s.addAxis(p.id, '第二时间轴');
      s.select(null);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return { ax1, ax2, n1, n2, c1 };
    `);

  /* ================================================================= */
  /* 1. panel：四种右侧面板切换与编辑                                  */
  /* ================================================================= */
  await suite.section('panel', async () => {
    await suite.check('未选中时渲染项目/当前页面板，可编辑项目名与页面名', async () => {
      await resetProject();
      const res = await page.evaluate<{
        panelTitle: string | null;
        projectTitle: string;
        projectHeader: string | null;
        pageTitle: string;
        tabText: string | null;
      }>(`
        const panelTitle = document.querySelector('#panel .panel-title')?.textContent ?? null;
        const projInput = document.querySelector('#panel [data-field="project-title"]');
        const pageInput = document.querySelector('#panel [data-field="page-title"]');
        if (!projInput || !pageInput) throw new Error('找不到项目/页面输入框');
        projInput.value = '阶段三测试项目';
        projInput.dispatchEvent(new Event('input', { bubbles: true }));
        pageInput.value = '首页改名';
        pageInput.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));
        return {
          panelTitle,
          projectTitle: TL.store.project.meta.title,
          projectHeader: document.getElementById('project-name')?.textContent ?? null,
          pageTitle: TL.store.activePage().title,
          tabText: document.querySelector('#page-tabs .tab.is-active .tab-label')?.textContent ?? null,
        };
      `);
      assert.strictEqual(res.panelTitle, '项目');
      assert.strictEqual(res.projectTitle, '阶段三测试项目');
      assert.strictEqual(res.projectHeader, '阶段三测试项目');
      assert.strictEqual(res.pageTitle, '首页改名');
      assert.strictEqual(res.tabText, '首页改名');
    });

    await suite.check('选中时间轴面板：可改名并上下移动时间轴顺序', async () => {
      const ids = await resetProject();
      const res = await page.evaluate<{
        panelTitle: string | null;
        axisTitle: string;
        upDisabledAt0: boolean;
        downDisabledAt0: boolean;
        orderAfterDown: string[];
        upDisabledAt1: boolean;
        downDisabledAt1: boolean;
        orderAfterUp: string[];
      }>(`
        const s = TL.store;
        s.select(null, ${JSON.stringify(ids.ax1)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const panelTitle = document.querySelector('#panel .panel-title')?.textContent ?? null;
        const axisInput = document.querySelector('#panel [data-field="axis-title"]');
        if (!axisInput) throw new Error('找不到时间轴名称输入框');
        axisInput.value = '主时间轴';
        axisInput.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));

        const findBtn = (txt) => Array.from(document.querySelectorAll('#panel button')).find(b => b.textContent === txt);
        const up0 = findBtn('上移');
        const down0 = findBtn('下移');
        const upDisabledAt0 = Boolean(up0?.disabled);
        const downDisabledAt0 = Boolean(down0?.disabled);

        down0?.click();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const orderAfterDown = s.activePage().axes.map(a => a.id);

        const up1 = findBtn('上移');
        const down1 = findBtn('下移');
        const upDisabledAt1 = Boolean(up1?.disabled);
        const downDisabledAt1 = Boolean(down1?.disabled);

        up1?.click();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const orderAfterUp = s.activePage().axes.map(a => a.id);

        return {
          panelTitle,
          axisTitle: s.findAxis(${JSON.stringify(ids.ax1)})?.axis.title ?? '',
          upDisabledAt0,
          downDisabledAt0,
          orderAfterDown,
          upDisabledAt1,
          downDisabledAt1,
          orderAfterUp,
        };
      `);
      assert.strictEqual(res.panelTitle, '时间轴');
      assert.strictEqual(res.axisTitle, '主时间轴');
      assert.strictEqual(res.upDisabledAt0, true);
      assert.strictEqual(res.downDisabledAt0, false);
      assert.deepStrictEqual(res.orderAfterDown, [ids.ax2, ids.ax1]);
      assert.strictEqual(res.upDisabledAt1, false);
      assert.strictEqual(res.downDisabledAt1, true);
      assert.deepStrictEqual(res.orderAfterUp, [ids.ax1, ids.ax2]);
    });

    await suite.check('单选节点面板：编辑标题/时刻/正文/标记色与行内增改删链接及 .is-incomplete', async () => {
      const ids = await resetProject();
      const res = await page.evaluate<{
        panelTitle: string | null;
        title: string;
        time: string;
        body: string;
        pickedColor: string;
        autoColor: string;
        draftIncomplete: boolean;
        draftOpenDisabled: boolean;
        draftSaveDisabled: boolean;
        filledIncomplete: boolean;
        filledOpenDisabled: boolean;
        linksAfterAdd: Array<{ type: string; target: string; label: string }>;
        switchIncomplete: boolean;
        switchOpenDisabled: boolean;
        storedWhileIncompleteType: string;
        linksAfterEdit: Array<{ type: string; target: string; label: string }>;
        linksAfterRemove: number;
      }>(`
        const s = TL.store;
        s.select(${JSON.stringify(ids.n1)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const panelTitle = document.querySelector('#panel .panel-title')?.textContent ?? null;

        const titleIn = document.querySelector('#panel [data-field="title"]');
        const timeIn = document.querySelector('#panel [data-field="time"]');
        const bodyIn = document.querySelector('#panel [data-field="body"]');
        titleIn.value = '节点甲改';
        titleIn.dispatchEvent(new Event('input', { bubbles: true }));
        timeIn.value = '2026-04-01 10:30';
        timeIn.dispatchEvent(new Event('input', { bubbles: true }));
        bodyIn.value = '更新后的正文';
        bodyIn.dispatchEvent(new Event('input', { bubbles: true }));

        const swatches = document.querySelectorAll('#panel .swatches .swatch');
        swatches[1].click();
        await new Promise(r => requestAnimationFrame(r));
        const pickedColor = s.findNode(${JSON.stringify(ids.n1)}).color;

        document.querySelector('#panel .swatches .swatch-auto').click();
        await new Promise(r => requestAnimationFrame(r));
        const autoColor = s.findNode(${JSON.stringify(ids.n1)}).color;

        // 行内新增链接：未填目标时为 .is-incomplete 且禁用「打开」/「添加」
        const addLinkBtn = Array.from(document.querySelectorAll('#panel button')).find(b => b.textContent === '＋ 链接');
        addLinkBtn.click();
        await new Promise(r => requestAnimationFrame(r));
        const draftRow = document.querySelector('#panel .panel-link');
        const btnByText = (root, txt) => Array.from(root.querySelectorAll('button')).find(b => b.textContent === txt);
        const draftIncomplete = Boolean(draftRow?.classList.contains('is-incomplete'));
        const draftOpenDisabled = Boolean(btnByText(draftRow, '打开')?.disabled);
        const draftSaveDisabled = Boolean(btnByText(draftRow, '添加')?.disabled);

        const targetIn = draftRow.querySelector('[data-field="link:0:target"]');
        const labelIn = draftRow.querySelector('[data-field="link:0:label"]');
        targetIn.value = 'https://example.com/spec';
        targetIn.dispatchEvent(new Event('input', { bubbles: true }));
        labelIn.value = '设计文档';
        labelIn.dispatchEvent(new Event('input', { bubbles: true }));
        const filledIncomplete = Boolean(draftRow.classList.contains('is-incomplete'));
        const filledOpenDisabled = Boolean(btnByText(draftRow, '打开')?.disabled);

        btnByText(draftRow, '添加').click();
        await new Promise(r => requestAnimationFrame(r));
        const linksAfterAdd = structuredClone(s.findNode(${JSON.stringify(ids.n1)}).links);

        // 切换已存链接类型但目标未填时进入草稿态 .is-incomplete，禁用打开且不覆盖原链接
        const savedRow = document.querySelector('#panel .panel-link');
        const typeSelect = savedRow.querySelector('.panel-link-head select');
        typeSelect.value = 'file';
        typeSelect.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));

        const switchIncomplete = Boolean(savedRow.classList.contains('is-incomplete'));
        const switchOpenDisabled = Boolean(btnByText(savedRow, '打开')?.disabled);
        const storedWhileIncompleteType = s.findNode(${JSON.stringify(ids.n1)}).links[0].type;

        const targetIn2 = savedRow.querySelector('[data-field="link:0:target"]');
        targetIn2.value = 'D:\\\\docs\\\\v1.pdf';
        targetIn2.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));
        const linksAfterEdit = structuredClone(s.findNode(${JSON.stringify(ids.n1)}).links);

        savedRow.querySelector('button[aria-label="移除这个链接"]').click();
        await new Promise(r => requestAnimationFrame(r));
        const linksAfterRemove = s.findNode(${JSON.stringify(ids.n1)}).links.length;

        const node = s.findNode(${JSON.stringify(ids.n1)});
        return {
          panelTitle,
          title: node.title,
          time: node.time,
          body: node.body,
          pickedColor,
          autoColor,
          draftIncomplete,
          draftOpenDisabled,
          draftSaveDisabled,
          filledIncomplete,
          filledOpenDisabled,
          linksAfterAdd,
          switchIncomplete,
          switchOpenDisabled,
          storedWhileIncompleteType,
          linksAfterEdit,
          linksAfterRemove,
        };
      `);
      assert.strictEqual(res.panelTitle, '节点');
      assert.strictEqual(res.title, '节点甲改');
      assert.strictEqual(res.time, '2026-04-01 10:30');
      assert.strictEqual(res.body, '更新后的正文');
      assert.ok(res.pickedColor.length > 0, '应设置非空标记色');
      assert.strictEqual(res.autoColor, '', '点自动色块应恢复空字符串');
      assert.strictEqual(res.draftIncomplete, true);
      assert.strictEqual(res.draftOpenDisabled, true);
      assert.strictEqual(res.draftSaveDisabled, true);
      assert.strictEqual(res.filledIncomplete, false);
      assert.strictEqual(res.filledOpenDisabled, false);
      assert.deepStrictEqual(res.linksAfterAdd, [
        { type: 'web', target: 'https://example.com/spec', label: '设计文档' },
      ]);
      assert.strictEqual(res.switchIncomplete, true);
      assert.strictEqual(res.switchOpenDisabled, true);
      assert.strictEqual(res.storedWhileIncompleteType, 'web', '未填目标前不应覆盖原链接');
      assert.deepStrictEqual(res.linksAfterEdit, [
        { type: 'file', target: 'D:\\docs\\v1.pdf', label: '设计文档' },
      ]);
      assert.strictEqual(res.linksAfterRemove, 0);
    });

    await suite.check('多选批量面板：统一改色与批量删除', async () => {
      const ids = await resetProject();
      const res = await page.evaluate<{
        panelTitle: string | null;
        c1Color: string;
        c2Color: string;
        countBefore: number;
        countAfter: number;
        afterTitle: string | null;
      }>(`
        const s = TL.store;
        s.select(${JSON.stringify(ids.c1)});
        s.select(${JSON.stringify(ids.n2)}, null, { additive: true });
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

        const panelTitle = document.querySelector('#panel .panel-title')?.textContent ?? null;
        const swatches = document.querySelectorAll('#panel .swatches .swatch');
        swatches[2].click();
        await new Promise(r => requestAnimationFrame(r));

        const c1Color = s.findNode(${JSON.stringify(ids.c1)}).color;
        const c2Color = s.findNode(${JSON.stringify(ids.n2)}).color;
        const countBefore = s.nodeCount();

        const delBtn = document.querySelector('#panel .btn-danger');
        delBtn.click();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

        return {
          panelTitle,
          c1Color,
          c2Color,
          countBefore,
          countAfter: s.nodeCount(),
          afterTitle: document.querySelector('#panel .panel-title')?.textContent ?? null,
        };
      `);
      assert.strictEqual(res.panelTitle, '已选 2 个节点');
      assert.ok(res.c1Color.length > 0 && res.c1Color === res.c2Color, '多选改色应统一生效');
      assert.strictEqual(res.countBefore, 3);
      assert.strictEqual(res.countAfter, 1);
      assert.strictEqual(res.afterTitle, '项目');
    });

    assert.deepStrictEqual(page.errors, [], 'panel 节不应产生页面错误');
  });

  /* ================================================================= */
  /* 2. repaint：面板改标题/正文/时刻走 patchNode，改标记色走子树重绘  */
  /* ================================================================= */
  await suite.section('repaint', async () => {
    await suite.check('面板改标题/正文/时刻仅原地替换当前 .node-card，兄弟/子节点卡与面板输入框 DOM 实例保持不变', async () => {
      const ids = await resetProject();
      const res = await page.evaluate<{
        selfCardReplaced: boolean;
        selfLiPreserved: boolean;
        siblingCardPreserved: boolean;
        childCardPreserved: boolean;
        titleInputPreserved: boolean;
        bodyInputPreserved: boolean;
        timeInputPreserved: boolean;
        shownTitle: string | null;
        shownBody: string | null;
        shownTime: string | null;
      }>(`
        const s = TL.store;
        s.select(${JSON.stringify(ids.n1)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

        const cardOf = (id) => document.querySelector('li.node[data-node-id="' + id + '"] > .node-card');
        const li1Before = document.querySelector('li.node[data-node-id="${ids.n1}"]');
        const card1Before = cardOf(${JSON.stringify(ids.n1)});
        const siblingCardBefore = cardOf(${JSON.stringify(ids.n2)});
        const childCardBefore = cardOf(${JSON.stringify(ids.c1)});

        const titleIn = document.querySelector('#panel [data-field="title"]');
        const bodyIn = document.querySelector('#panel [data-field="body"]');
        const timeIn = document.querySelector('#panel [data-field="time"]');

        titleIn.value = '原地更新标题';
        titleIn.dispatchEvent(new Event('input', { bubbles: true }));
        bodyIn.value = '原地更新正文';
        bodyIn.dispatchEvent(new Event('input', { bubbles: true }));
        timeIn.value = '2026-08-08 18:00';
        timeIn.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));

        const li1After = document.querySelector('li.node[data-node-id="${ids.n1}"]');
        const card1After = cardOf(${JSON.stringify(ids.n1)});
        const siblingCardAfter = cardOf(${JSON.stringify(ids.n2)});
        const childCardAfter = cardOf(${JSON.stringify(ids.c1)});

        return {
          selfCardReplaced: card1After !== card1Before,
          selfLiPreserved: li1After === li1Before,
          siblingCardPreserved: siblingCardAfter === siblingCardBefore,
          childCardPreserved: childCardAfter === childCardBefore,
          titleInputPreserved: document.querySelector('#panel [data-field="title"]') === titleIn,
          bodyInputPreserved: document.querySelector('#panel [data-field="body"]') === bodyIn,
          timeInputPreserved: document.querySelector('#panel [data-field="time"]') === timeIn,
          shownTitle: card1After?.querySelector('.node-title')?.textContent ?? null,
          shownBody: card1After?.querySelector('.node-body')?.textContent ?? null,
          shownTime: card1After?.querySelector('.node-time')?.textContent ?? null,
        };
      `);
      assert.strictEqual(res.selfCardReplaced, true, '被改节点自己的 .node-card 应原地替换');
      assert.strictEqual(res.selfLiPreserved, true, '被改节点外层 li.node 应保持不变');
      assert.strictEqual(res.siblingCardPreserved, true, '兄弟节点 .node-card DOM 引用应保持 ===');
      assert.strictEqual(res.childCardPreserved, true, '子节点 .node-card DOM 引用应保持 ===');
      assert.strictEqual(res.titleInputPreserved, true, '右侧面板标题输入框 DOM 引用应保持 ===');
      assert.strictEqual(res.bodyInputPreserved, true, '右侧面板正文输入框 DOM 引用应保持 ===');
      assert.strictEqual(res.timeInputPreserved, true, '右侧面板时刻输入框 DOM 引用应保持 ===');
      assert.strictEqual(res.shownTitle, '原地更新标题');
      assert.strictEqual(res.shownBody, '原地更新正文');
      assert.strictEqual(res.shownTime, '2026-08-08 18:00');
    });

    await suite.check('修改标记色 color 触发子树重绘并更新父子 --branch CSS 变量', async () => {
      const ids = await resetProject();
      const res = await page.evaluate<{
        parentBefore: string;
        childBefore: string;
        parentAfter: string;
        childAfter: string;
      }>(`
        const s = TL.store;
        s.select(${JSON.stringify(ids.n1)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const branchOf = (id) =>
          document.querySelector('li.node[data-node-id="' + id + '"]')?.style.getPropertyValue('--branch').trim() ?? '';
        const parentBefore = branchOf(${JSON.stringify(ids.n1)});
        const childBefore = branchOf(${JSON.stringify(ids.c1)});

        // 点击天蓝色色块（第 5 个彩色块，索引 5）
        document.querySelectorAll('#panel .swatches .swatch')[5].click();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

        return {
          parentBefore,
          childBefore,
          parentAfter: branchOf(${JSON.stringify(ids.n1)}),
          childAfter: branchOf(${JSON.stringify(ids.c1)}),
        };
      `);
      assert.notStrictEqual(res.parentAfter, res.parentBefore, '父节点 --branch 应更新');
      assert.strictEqual(res.childAfter, res.parentAfter, '子节点应继承新的 --branch');
      assert.notStrictEqual(res.childAfter, res.childBefore, '子节点 --branch 应随子树重绘更新');
    });

    assert.deepStrictEqual(page.errors, [], 'repaint 节不应产生页面错误');
  });

  /* ================================================================= */
  /* 3. focus：面板 textarea 焦点、选区与滚动偏移保护                  */
  /* ================================================================= */
  await suite.section('focus', async () => {
    await suite.check('textarea[data-field="body"] 中间光标与 scrollTop > 0 时真实鼠标点击 .node-toggle，焦点/光标/滚动全部保留并可继续打字', async () => {
      const ids = await resetProject();
      const setupInfo = await page.evaluate<{
        beforeStart: number;
        beforeEnd: number;
        beforeScrollTop: number;
      }>(`
        const s = TL.store;
        const lines = Array.from({ length: 45 }, (_, i) => '第' + String(i).padStart(2, '0') + '行：用于撑出滚动条的一段测试正文').join('\\n');
        s.setField(${JSON.stringify(ids.n1)}, 'body', lines);
        s.select(${JSON.stringify(ids.n1)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const area = document.querySelector('#panel textarea[data-field="body"]');
        area.focus();
        const mid = Math.floor(area.value.length / 2);
        area.setSelectionRange(mid, mid);
        area.scrollTop = 110;
        return {
          beforeStart: area.selectionStart,
          beforeEnd: area.selectionEnd,
          beforeScrollTop: area.scrollTop,
        };
      `);
      assert.ok(setupInfo.beforeScrollTop > 0, '前提：textarea 必须存在滚动偏移');

      const toggleSel = `li.node[data-node-id="${ids.n1}"] > .node-card > .node-edge > .node-toggle`;
      // 45 行长正文在 168px 卡片内折行后高度超出 900px 视口，先将画布滚到折叠按钮居中可见处再真实点击
      await page.evaluate(`
        const toggle = document.querySelector(${JSON.stringify(toggleSel)});
        if (!toggle) throw new Error('找不到折叠按钮');
        toggle.scrollIntoView({ block: 'center', inline: 'nearest' });
        await new Promise(r => requestAnimationFrame(r));
        return true;
      `);
      await helper.realClick(toggleSel);
      await sleep(120);

      const afterClick = await page.evaluate<{
        collapsed: boolean;
        focusedBody: boolean;
        afterStart: number;
        afterEnd: number;
        afterScrollTop: number;
      }>(`
        const area = document.querySelector('#panel textarea[data-field="body"]');
        return {
          collapsed: TL.store.isCollapsed(${JSON.stringify(ids.n1)}),
          focusedBody: document.activeElement === area,
          afterStart: area ? area.selectionStart : -1,
          afterEnd: area ? area.selectionEnd : -1,
          afterScrollTop: area ? area.scrollTop : -1,
        };
      `);
      assert.strictEqual(afterClick.collapsed, true, '点击折叠按钮后父节点应折叠');
      assert.strictEqual(afterClick.focusedBody, true, '面板重建后焦点应仍在 textarea[data-field="body"]');
      assert.strictEqual(afterClick.afterStart, setupInfo.beforeStart, 'selectionStart 应保持原位');
      assert.strictEqual(afterClick.afterEnd, setupInfo.beforeEnd, 'selectionEnd 应保持原位');
      assert.strictEqual(afterClick.afterScrollTop, setupInfo.beforeScrollTop, 'scrollTop 应保持原位');

      await helper.type('【续写】');
      await sleep(100);

      const afterType = await page.evaluate<{
        storedBody: string;
        textareaVal: string;
        caret: number;
      }>(`
        const area = document.querySelector('#panel textarea[data-field="body"]');
        return {
          storedBody: TL.store.findNode(${JSON.stringify(ids.n1)})?.body ?? '',
          textareaVal: area?.value ?? '',
          caret: area ? area.selectionStart : -1,
        };
      `);
      assert.strictEqual(afterType.storedBody, afterType.textareaVal);
      assert.strictEqual(
        afterType.textareaVal.slice(setupInfo.beforeStart, setupInfo.beforeStart + 4),
        '【续写】',
        '继续敲字应写入原光标位置'
      );
      assert.strictEqual(afterType.caret, setupInfo.beforeStart + 4);
    });

    await suite.check('非 panel 更新（如切换面板输入时的 title 光标）也保持输入焦点与光标位置', async () => {
      const ids = await resetProject();
      const res = await page.evaluate<{
        focused: boolean;
        before: number;
        after: number;
        value: string;
      }>(`
        const s = TL.store;
        s.select(${JSON.stringify(ids.n1)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const input = document.querySelector('#panel input[data-field="title"]');
        input.focus();
        input.value = '甲乙丙丁戊';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.setSelectionRange(2, 2);
        const before = input.selectionStart;
        // 触发非 panel 更新导致 panel 重建
        s.toggleCollapse(${JSON.stringify(ids.n1)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const fresh = document.querySelector('#panel input[data-field="title"]');
        return {
          focused: document.activeElement === fresh,
          before,
          after: fresh ? fresh.selectionStart : -1,
          value: fresh ? fresh.value : '',
        };
      `);
      assert.strictEqual(res.focused, true);
      assert.strictEqual(res.after, res.before);
      assert.strictEqual(res.value, '甲乙丙丁戊');
    });

    assert.deepStrictEqual(page.errors, [], 'focus 节不应产生页面错误');
  });

  /* ================================================================= */
  /* 4. hint：被折叠隐藏时的「正在输入」浮标位置与生命周期              */
  /* ================================================================= */
  await suite.section('hint', async () => {
    await suite.check('纵向视图：选中子节点且焦点在面板输入框时，折叠父节点后在父节点 .node-edge 右侧显示 .typing-hint', async () => {
      const ids = await resetProject();
      await page.evaluate(`
        TL.store.select(${JSON.stringify(ids.c1)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return true;
      `);
      await helper.realClick('#panel input[data-field="title"]');
      await helper.realClick(`li.node[data-node-id="${ids.n1}"] > .node-card > .node-edge > .node-toggle`);
      await sleep(100);

      const res = await page.evaluate<{
        childInDom: boolean;
        hintText: string | null;
        inEdge: boolean;
        anchorId: string | null;
        anchorTyping: boolean;
        gapRight: number;
        centerDiff: number;
        rightOfCard: boolean;
      }>(`
        const hint = document.querySelector('.typing-hint');
        const parentLi = document.querySelector('li.node[data-node-id="${ids.n1}"]');
        const card = parentLi?.querySelector(':scope > .node-card');
        const toggle = card?.querySelector(':scope > .node-edge > .node-toggle');
        const hr = hint?.getBoundingClientRect();
        const tr = toggle?.getBoundingClientRect();
        const cr = card?.getBoundingClientRect();
        return {
          childInDom: Boolean(document.querySelector('li.node[data-node-id="${ids.c1}"]')),
          hintText: hint?.textContent ?? null,
          inEdge: Boolean(hint?.parentElement?.classList.contains('node-edge')),
          anchorId: hint?.closest('li.node')?.dataset.nodeId ?? null,
          anchorTyping: Boolean(card?.classList.contains('is-typing')),
          gapRight: hr && tr ? Math.round(hr.left - tr.right) : -999,
          centerDiff: hr && tr ? Math.abs((hr.top + hr.bottom) / 2 - (tr.top + tr.bottom) / 2) : 999,
          rightOfCard: Boolean(hr && cr && hr.left >= cr.right),
        };
      `);
      assert.strictEqual(res.childInDom, false);
      assert.strictEqual(res.hintText, '正在输入：子节点一 · 标题');
      assert.strictEqual(res.inEdge, true);
      assert.strictEqual(res.anchorId, ids.n1);
      assert.strictEqual(res.anchorTyping, true);
      assert.ok(Math.abs(res.gapRight - 6) <= 2, `纵向浮标应在折叠按钮右侧约 6px，实际 ${res.gapRight}`);
      assert.ok(res.centerDiff <= 2, `纵向浮标应与折叠按钮垂直居中对齐，偏差 ${res.centerDiff}`);
      assert.strictEqual(res.rightOfCard, true);
    });

    await suite.check('横向视图：浮标位于最近可见祖先折叠按钮正下方，且字段切换为正文时文案更新', async () => {
      const ids = await resetProject();
      const res = await page.evaluate<{
        hintText: string | null;
        anchorId: string | null;
        gapBelow: number;
        centerDiff: number;
      }>(`
        const s = TL.store;
        s.setView('horizontal');
        s.select(${JSON.stringify(ids.c1)});
        s.toggleCollapse(${JSON.stringify(ids.n1)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const bodyArea = document.querySelector('#panel textarea[data-field="body"]');
        bodyArea.focus();
        bodyArea.dispatchEvent(new Event('focusin', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));
        const hint = document.querySelector('.typing-hint');
        const toggle = document.querySelector('li.node[data-node-id="${ids.n1}"] > .node-card > .node-edge > .node-toggle');
        const hr = hint?.getBoundingClientRect();
        const tr = toggle?.getBoundingClientRect();
        return {
          hintText: hint?.textContent ?? null,
          anchorId: hint?.closest('li.node')?.dataset.nodeId ?? null,
          gapBelow: hr && tr ? Math.round(hr.top - tr.bottom) : -999,
          centerDiff: hr && tr ? Math.abs((hr.left + hr.right) / 2 - (tr.left + tr.right) / 2) : 999,
        };
      `);
      assert.strictEqual(res.hintText, '正在输入：子节点一 · 正文');
      assert.strictEqual(res.anchorId, ids.n1);
      assert.ok(Math.abs(res.gapBelow - 5) <= 2, `横向浮标应在折叠按钮正下方约 5px，实际 ${res.gapBelow}`);
      assert.ok(res.centerDiff <= 2, `横向浮标应与折叠按钮水平居中对齐，偏差 ${res.centerDiff}`);
    });

    await suite.check('多层折叠展开外层时浮标移至内层可见祖先；节点可见或面板失焦后浮标消失', async () => {
      const ids = await resetProject();
      const res = await page.evaluate<{
        bothCollapsedAnchor: string | null;
        bothCollapsedText: string | null;
        midAnchor: string | null;
        midText: string | null;
        afterExpandAll: boolean;
        whileBlurred: boolean;
      }>(`
        const s = TL.store;
        const leaf = s.addChild(${JSON.stringify(ids.c1)});
        s.setField(leaf, 'title', '孙节点一');
        s.select(leaf);
        s.toggleCollapse(${JSON.stringify(ids.c1)});
        s.toggleCollapse(${JSON.stringify(ids.n1)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

        const focusTitle = () => {
          const el = document.querySelector('#panel input[data-field="title"]');
          el.focus();
          el.dispatchEvent(new Event('focusin', { bubbles: true }));
        };

        focusTitle();
        await new Promise(r => requestAnimationFrame(r));
        const h1 = document.querySelector('.typing-hint');
        const bothCollapsedAnchor = h1?.closest('li.node')?.dataset.nodeId ?? null;
        const bothCollapsedText = h1?.textContent ?? null;

        // 展开外层 n1，此时 c1 可见但仍折叠 -> 浮标应移至 c1
        s.toggleCollapse(${JSON.stringify(ids.n1)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        focusTitle();
        await new Promise(r => requestAnimationFrame(r));
        const h2 = document.querySelector('.typing-hint');
        const midAnchor = h2?.closest('li.node')?.dataset.nodeId ?? null;
        const midText = h2?.textContent ?? null;

        // 面板输入框失焦后浮标消失
        const active = document.querySelector('#panel input[data-field="title"]');
        active.blur();
        await new Promise(r => setTimeout(r, 50));
        const whileBlurred = Boolean(document.querySelector('.typing-hint'));

        // 重新聚焦并展开内层 c1 -> 节点自身可见，浮标消失
        focusTitle();
        s.toggleCollapse(${JSON.stringify(ids.c1)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const afterExpandAll = Boolean(document.querySelector('.typing-hint'));

        return {
          bothCollapsedAnchor,
          bothCollapsedText,
          midAnchor,
          midText,
          afterExpandAll,
          whileBlurred,
        };
      `);
      assert.strictEqual(res.bothCollapsedAnchor, ids.n1);
      assert.strictEqual(res.bothCollapsedText, '正在输入：孙节点一 · 标题');
      assert.strictEqual(res.midAnchor, ids.c1);
      assert.strictEqual(res.midText, '正在输入：孙节点一 · 标题');
      assert.strictEqual(res.whileBlurred, false, '面板失焦后浮标应消失');
      assert.strictEqual(res.afterExpandAll, false, '节点自身可见后浮标应消失');
    });

    assert.deepStrictEqual(page.errors, [], 'hint 节不应产生页面错误');
  });

  /* ================================================================= */
  /* 5. perf：2000 节点下面板修改单节点标题/正文局部重绘平均 < 16ms    */
  /* ================================================================= */
  await suite.section('perf', async () => {
    await suite.check('2000 节点下面板修改标题与正文触发 patchNode，单次按键平均耗时 < 16ms', async () => {
      const res = await page.evaluate<{
        nodeCount: number;
        renderedCards: number;
        otherCardsPreserved: boolean;
        panelInputsPreserved: boolean;
        titleSamples: number[];
        bodySamples: number[];
        avgMs: number;
        maxMs: number;
        finalTitle: string | null;
        finalBody: string | null;
      }>(`
        const s = TL.store;
        s.reset();
        const ax = s.activePage().axes[0].id;
        let targetId = '';

        // 使用 store.batch 构建 2000 个展开可见节点（50 根 × 每根含自身共 40 节点）
        s.batch('构建 2000 节点基准', () => {
          for (let r = 0; r < 50; r++) {
            const rootId = s.addNodeToAxis(ax);
            s.setField(rootId, 'title', '主干 ' + r);
            if (r === 25) targetId = rootId;
            for (let c = 0; c < 39; c++) {
              const cid = s.addChild(rootId);
              s.setField(cid, 'title', '分支 ' + r + '-' + c);
            }
          }
        });

        s.select(targetId);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

        const canvas = document.getElementById('canvas');
        const allCards = Array.from(canvas.querySelectorAll('.node-card'));
        const otherCards = allCards.filter(c => c.dataset.nodeId !== targetId);
        const titleIn = document.querySelector('#panel input[data-field="title"]');
        const bodyIn = document.querySelector('#panel textarea[data-field="body"]');

        // 预热 2 次后各测 15 次连续按键输入
        titleIn.focus();
        titleIn.value = '预热标题';
        titleIn.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(r));

        const titleSamples = [];
        for (let i = 0; i < 15; i++) {
          titleIn.value = '基准标题-' + i;
          const t0 = performance.now();
          titleIn.dispatchEvent(new Event('input', { bubbles: true }));
          titleSamples.push(performance.now() - t0);
          await new Promise(r => requestAnimationFrame(r));
        }

        bodyIn.focus();
        const bodySamples = [];
        for (let i = 0; i < 15; i++) {
          bodyIn.value = '基准正文段落-' + i;
          const t0 = performance.now();
          bodyIn.dispatchEvent(new Event('input', { bubbles: true }));
          bodySamples.push(performance.now() - t0);
          await new Promise(r => requestAnimationFrame(r));
        }

        const allSamples = [...titleSamples, ...bodySamples];
        const avgMs = allSamples.reduce((a, b) => a + b, 0) / allSamples.length;
        const maxMs = Math.max(...allSamples);
        const targetCard = canvas.querySelector('li.node[data-node-id="' + targetId + '"] > .node-card');

        return {
          nodeCount: s.nodeCount(),
          renderedCards: allCards.length,
          otherCardsPreserved: otherCards.every(c => canvas.contains(c)),
          panelInputsPreserved:
            document.querySelector('#panel input[data-field="title"]') === titleIn &&
            document.querySelector('#panel textarea[data-field="body"]') === bodyIn,
          titleSamples: titleSamples.map(v => Math.round(v * 100) / 100),
          bodySamples: bodySamples.map(v => Math.round(v * 100) / 100),
          avgMs: Math.round(avgMs * 100) / 100,
          maxMs: Math.round(maxMs * 100) / 100,
          finalTitle: targetCard?.querySelector('.node-title')?.textContent ?? null,
          finalBody: targetCard?.querySelector('.node-body')?.textContent ?? null,
        };
      `);
      console.log(
        `       （2000 节点 patchNode 30 次按键：平均 ${res.avgMs.toFixed(2)}ms，最慢 ${res.maxMs.toFixed(2)}ms）`
      );
      assert.strictEqual(res.nodeCount, 2000, '前提：总节点数应为 2000');
      assert.strictEqual(res.renderedCards, 2000, '前提：2000 张节点卡均应渲染到画布');
      assert.strictEqual(res.otherCardsPreserved, true, '其余 1999 张节点卡 DOM 实例应原样保留');
      assert.strictEqual(res.panelInputsPreserved, true, '面板输入框 DOM 实例应原样保留');
      assert.ok(res.avgMs < 16, `单次按键局部重绘平均耗时应 < 16ms，实际 ${res.avgMs}ms`);
      assert.strictEqual(res.finalTitle, '基准标题-14');
      assert.strictEqual(res.finalBody, '基准正文段落-14');
    });

    assert.deepStrictEqual(page.errors, [], 'perf 节不应产生页面错误');
  });

  suite.finish();
} finally {
  await browser.close();
}
